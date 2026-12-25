"use strict";

const SETTINGS_KEY = "texture-loader-selected-packs";
const PACKS_FOLDER_NAME = "texture-packs";

let packsDir = null;
let allPacks = []; // Array of pack metadata objects
let selectedOrder = []; // Array of zip filenames, index 0 = highest priority
let activeTextures = []; // GPU Textures created for applied sprites
const originalRegions = {}; // regionName -> saved AtlasRegion snapshot
let lastApplyStats = { packs: 0, applied: 0, skipped: 0 };

let selectorDialog = null;
let listsContainer = null;
let filterQuery = "";
let availScroll = 0;
let selScroll = 0;

function getPacksDir(){
    if(packsDir == null){
        packsDir = Vars.dataDirectory.child(PACKS_FOLDER_NAME);
    }
    if(!packsDir.exists()){
        packsDir.mkdirs();
    }
    return packsDir;
}

function isMacMetadata(file){
    const path = String(file.path());
    const name = String(file.name());
    return path.indexOf("__MACOSX") >= 0 || name.indexOf("._") === 0;
}

function findPackRoot(zipRoot){
    if(zipRoot.child("pack-data.json").exists() || zipRoot.child("pack-icon.png").exists()){
        return zipRoot;
    }

    const entries = zipRoot.list();
    const candidates = [];
    for(let i = 0; i < entries.length; i++){
        const entry = entries[i];
        if(!isMacMetadata(entry) && String(entry.name()) !== ""){
            candidates.push(entry);
        }
    }

    if(candidates.length === 1 && candidates[0].isDirectory()){
        const sub = candidates[0];
        if(sub.child("pack-data.json").exists() || sub.child("pack-icon.png").exists()){
            return sub;
        }
    }

    return zipRoot;
}

function collectPackFiles(root){
    const textFiles = [];
    const textureFiles = [];
    const iconFile = root.child("pack-icon.png");
    const iconPath = String(iconFile.path());

    const all = root.findAll(boolf(f => !f.isDirectory() && !isMacMetadata(f)));
    for(let i = 0; i < all.size; i++){
        const f = all.get(i);
        const fPath = String(f.path());
        if(f.extEquals("text")){
            textFiles.push(f);
        }else if(f.extEquals("png") && fPath !== iconPath && String(f.name()) !== "pack-icon.png"){
            textureFiles.push(f);
        }
    }

    return { textFiles: textFiles, textureFiles: textureFiles };
}

function inspectZipPack(zipFile, loadIconTexture){
    const errors = [];
    let zip = null;

    try{
        zip = new ZipFi(zipFile);
        const root = findPackRoot(zip);

        const dataFile = root.child("pack-data.json");
        const iconFile = root.child("pack-icon.png");
        const collected = collectPackFiles(root);

        let displayName = "";
        let description = "";

        if(!dataFile.exists() || dataFile.isDirectory()){
            errors.push("Missing pack-data.json");
        }else{
            try{
                const jval = Jval.read(dataFile.readString());
                if(!jval.isObject()){
                    errors.push("pack-data.json must be a JSON object");
                }else{
                    displayName = String(jval.getString("displayName", jval.getString("name", jval.getString("title", "")))).trim();
                    description = String(jval.getString("description", jval.getString("desc", "")));
                    if(!displayName){
                        errors.push("pack-data.json must define 'displayName' (or 'name')");
                    }
                }
            }catch(e){
                errors.push("Invalid pack-data.json: " + e.message);
            }
        }

        let iconTexture = null;
        if(!iconFile.exists() || iconFile.isDirectory()){
            errors.push("Missing pack-icon.png");
        }else{
            let pix = null;
            try{
                pix = new Pixmap(iconFile.readBytes());
                if(loadIconTexture){
                    iconTexture = new Texture(pix);
                    iconTexture.setFilter(TextureFilter.linear, TextureFilter.linear);
                }
            }catch(e){
                errors.push("Invalid pack-icon.png: " + e.message);
            }finally{
                if(pix != null){
                    pix.dispose();
                }
            }
        }

        if(collected.textFiles.length === 0){
            errors.push("Missing a .text file (e.g. pack.text)");
        }

        let textFileName = "";
        let textContent = "";
        if(collected.textFiles.length > 0){
            const tf = collected.textFiles[0];
            textFileName = String(tf.name());
            try{
                const raw = String(tf.readString());
                textContent = raw.length > 16384 ? raw.substring(0, 16384) + "\n...(truncated)" : raw;
            }catch(e){
                textContent = "(Unable to read " + textFileName + ")";
            }
        }

        if(errors.length > 0){
            if(iconTexture != null){
                iconTexture.dispose();
            }
            return {
                valid: false,
                errors: errors
            };
        }

        return {
            valid: true,
            id: String(zipFile.name()),
            file: zipFile,
            displayName: displayName,
            description: description,
            textFileName: textFileName,
            textContent: textContent,
            textureCount: collected.textureFiles.length,
            iconTexture: iconTexture
        };
    }catch(e){
        return {
            valid: false,
            errors: ["Could not open .zip archive: " + e.message]
        };
    }finally{
        if(zip != null){
            zip.delete();
        }
    }
}

function disposePackIcons(){
    for(let i = 0; i < allPacks.length; i++){
        if(allPacks[i].iconTexture != null){
            allPacks[i].iconTexture.dispose();
            allPacks[i].iconTexture = null;
        }
    }
}

function loadSavedSelection(){
    try{
        const raw = Core.settings.getString(SETTINGS_KEY, "[]");
        const parsed = JSON.parse(raw);
        if(Array.isArray(parsed)){
            selectedOrder = parsed.filter(x => typeof x === "string");
            return;
        }
    }catch(e){
        Log.err("TextureLoader: failed to parse saved selection", e);
    }
    selectedOrder = [];
}

function saveSelection(){
    Core.settings.put(SETTINGS_KEY, JSON.stringify(selectedOrder));
}

function reloadPackList(loadIcons){
    disposePackIcons();
    allPacks = [];

    const dir = getPacksDir();
    const files = dir.list();
    for(let i = 0; i < files.length; i++){
        const file = files[i];
        if(file.isDirectory() || !file.extEquals("zip")) continue;

        const info = inspectZipPack(file, loadIcons);
        if(info.valid){
            allPacks.push(info);
        }else{
            Log.warn("TextureLoader: skipping invalid pack '@': @", file.name(), info.errors.join("; "));
        }
    }

    allPacks.sort((a, b) => a.displayName.toLowerCase().localeCompare(b.displayName.toLowerCase()));

    const validIds = {};
    for(let i = 0; i < allPacks.length; i++){
        validIds[allPacks[i].id] = true;
    }
    const cleaned = [];
    for(let i = 0; i < selectedOrder.length; i++){
        if(validIds[selectedOrder[i]] && cleaned.indexOf(selectedOrder[i]) < 0){
            cleaned.push(selectedOrder[i]);
        }
    }
    if(cleaned.length !== selectedOrder.length){
        selectedOrder = cleaned;
        saveSelection();
    }
}

function getPackById(id){
    for(let i = 0; i < allPacks.length; i++){
        if(allPacks[i].id === id) return allPacks[i];
    }
    return null;
}

function getRegionName(file){
    const base = String(file.nameWithoutExtension());
    const dot = base.indexOf(".");
    return dot >= 0 ? base.substring(0, dot) : base;
}

function snapshotRegion(regionName, region){
    if(originalRegions[regionName]) return;
    originalRegions[regionName] = {
        texture: region.texture,
        u: region.u,
        v: region.v,
        u2: region.u2,
        v2: region.v2,
        width: region.width,
        height: region.height,
        scale: region.scale,
        offsetX: region.offsetX,
        offsetY: region.offsetY,
        packedWidth: region.packedWidth,
        packedHeight: region.packedHeight,
        originalWidth: region.originalWidth,
        originalHeight: region.originalHeight,
        rotate: region.rotate
    };
}

function restoreAllRegions(){
    const keys = Object.keys(originalRegions);
    for(let i = 0; i < keys.length; i++){
        const name = keys[i];
        if(!Core.atlas.has(name)) continue;

        const region = Core.atlas.find(name);
        const orig = originalRegions[name];
        region.texture = orig.texture;
        region.u = orig.u;
        region.v = orig.v;
        region.u2 = orig.u2;
        region.v2 = orig.v2;
        region.width = orig.width;
        region.height = orig.height;
        region.scale = orig.scale;
        region.offsetX = orig.offsetX;
        region.offsetY = orig.offsetY;
        region.packedWidth = orig.packedWidth;
        region.packedHeight = orig.packedHeight;
        region.originalWidth = orig.originalWidth;
        region.originalHeight = orig.originalHeight;
        region.rotate = orig.rotate;
    }
}

function disposeActiveTextures(){
    for(let i = 0; i < activeTextures.length; i++){
        activeTextures[i].dispose();
    }
    activeTextures = [];
}

function applyRegionTexture(regionName, tex){
    const region = Core.atlas.find(regionName);
    snapshotRegion(regionName, region);
    const orig = originalRegions[regionName];

    region.texture = tex;
    region.set(0, 0, tex.width, tex.height);
    region.offsetX = 0;
    region.offsetY = 0;
    region.rotate = false;
    region.packedWidth = tex.width;
    region.packedHeight = tex.height;
    region.originalWidth = tex.width;
    region.originalHeight = tex.height;

    if(orig.originalWidth > 0 && tex.width > 0){
        region.scale = orig.scale * (orig.originalWidth / tex.width);
    }else{
        region.scale = orig.scale;
    }
}

function applyActivePacks(){
    if(Core.atlas == null) return;

    restoreAllRegions();
    disposeActiveTextures();

    const linear = Core.settings.getBool("linear", true);
    const filter = linear ? TextureFilter.linear : TextureFilter.nearest;
    const overridden = {};
    let appliedCount = 0;
    let skippedCount = 0;
    let activePackCount = 0;

    // Top-to-bottom so highest priority pack wins without loading shadowed sprites.
    for(let i = 0; i < selectedOrder.length; i++){
        const pack = getPackById(selectedOrder[i]);
        if(pack == null || !pack.file.exists()) continue;
        activePackCount++;

        let zip = null;
        try{
            zip = new ZipFi(pack.file);
            const root = findPackRoot(zip);
            const collected = collectPackFiles(root);
            const texFiles = collected.textureFiles;

            const explicitNames = {};
            for(let j = 0; j < texFiles.length; j++){
                explicitNames[getRegionName(texFiles[j])] = true;
            }

            for(let j = 0; j < texFiles.length; j++){
                const file = texFiles[j];
                const regionName = getRegionName(file);

                if(overridden[regionName]) continue;
                if(!Core.atlas.has(regionName)){
                    skippedCount++;
                    continue;
                }

                let pix = null;
                try{
                    pix = new Pixmap(file.readBytes());
                    if(linear){
                        Pixmaps.bleed(pix, 2);
                    }
                    const tex = new Texture(pix);
                    tex.setFilter(filter, filter);
                    activeTextures.push(tex);

                    applyRegionTexture(regionName, tex);
                    overridden[regionName] = true;
                    appliedCount++;

                    // Sync matching -ui icon for items, liquids, and status effects unless explicitly provided.
                    if((regionName.indexOf("item-") === 0 || regionName.indexOf("liquid-") === 0 || regionName.indexOf("status-") === 0) &&
                        regionName.lastIndexOf("-ui") !== regionName.length - 3){
                        const uiName = regionName + "-ui";
                        if(!explicitNames[uiName] && !overridden[uiName] && Core.atlas.has(uiName)){
                            applyRegionTexture(uiName, tex);
                            overridden[uiName] = true;
                        }
                    }
                }catch(e){
                    Log.err("TextureLoader: failed loading sprite '" + regionName + "' from " + pack.id, e);
                }finally{
                    if(pix != null){
                        pix.dispose();
                    }
                }
            }
        }catch(e){
            Log.err("TextureLoader: failed applying pack " + pack.id, e);
        }finally{
            if(zip != null){
                zip.delete();
            }
        }
    }

    lastApplyStats = {
        packs: activePackCount,
        applied: appliedCount,
        skipped: skippedCount
    };
}

function uniquePackDest(dir, originalName){
    const base = originalName.endsWith(".zip") ? originalName.substring(0, originalName.length - 4) : originalName;
    const sanitized = Strings.sanitizeFilename(base) || "texture-pack";
    let candidate = dir.child(sanitized + ".zip");
    let count = 1;
    while(candidate.exists()){
        candidate = dir.child(sanitized + "-" + count + ".zip");
        count++;
    }
    return candidate;
}

function importPackFile(file){
    if(file == null || !file.exists()){
        Vars.ui.showErrorMessage("Selected file does not exist.");
        return;
    }
    if(!file.extEquals("zip")){
        Vars.ui.showErrorMessage("Texture packs must be .zip files.");
        return;
    }

    const validation = inspectZipPack(file, false);
    if(!validation.valid){
        Vars.ui.showErrorMessage("Invalid texture pack:\n\n- " + validation.errors.join("\n- "));
        return;
    }

    const dest = uniquePackDest(getPacksDir(), String(file.name()));
    try{
        file.copyTo(dest);
        reloadPackList(true);
        rebuildLists();
        Vars.ui.showInfoToast("Imported '" + validation.displayName + "' (" + validation.textureCount + " textures)", 3.5);
    }catch(e){
        if(dest.exists()) dest.delete();
        Vars.ui.showException("Failed to import texture pack.", e);
        Log.err(e);
    }
}

function showPackInfoDialog(pack){
    const info = new BaseDialog(pack.displayName);
    info.addCloseButton();

    const maxW = Math.min(540, Core.graphics.getWidth() / Scl.scl(1) - 48);

    info.cont.table(t => {
        t.margin(12).defaults().left();

        t.table(header => {
            if(pack.iconTexture != null){
                header.add(new BorderImage(pack.iconTexture, 4).border(Pal.accent))
                    .size(84).padRight(14);
            }
            header.table(meta => {
                meta.left().defaults().left();
                meta.add("[accent]" + pack.displayName).wrap().width(maxW - 130).row();
                if(pack.description){
                    meta.add("[lightgray]" + pack.description).wrap().width(maxW - 130).padTop(4).row();
                }
                meta.add("[gray]" + pack.id + "  •  " + pack.textureCount + " texture" + (pack.textureCount === 1 ? "" : "s"))
                    .padTop(6).row();
            }).growX();
        }).growX().row();

        t.image().color(Pal.gray).height(3).growX().padTop(10).padBottom(10).row();
        t.add("[accent]" + pack.textFileName).padBottom(6).row();
        t.table(Styles.black6, box => {
            box.pane(p => {
                p.margin(8).left().top();
                p.add(pack.textContent || "[gray](empty)").wrap().width(maxW - 44).left().top();
            }).with(sp => sp.setScrollingDisabled(true, false)).grow();
        }).width(maxW)
            .height(Math.min(260, Math.max(120, Core.graphics.getHeight() / Scl.scl(1) * 0.3)))
            .growX();
    }).width(maxW);

    info.show();
}

function movePackToSelected(packId){
    if(selectedOrder.indexOf(packId) < 0){
        selectedOrder.unshift(packId);
        saveSelection();
        applyActivePacks();
        rebuildLists();
    }
}

function movePackToAvailable(packId){
    const idx = selectedOrder.indexOf(packId);
    if(idx >= 0){
        selectedOrder.splice(idx, 1);
        saveSelection();
        applyActivePacks();
        rebuildLists();
    }
}

function shiftSelectedPack(index, delta){
    const target = index + delta;
    if(target < 0 || target >= selectedOrder.length) return;
    const tmp = selectedOrder[index];
    selectedOrder[index] = selectedOrder[target];
    selectedOrder[target] = tmp;
    saveSelection();
    applyActivePacks();
    rebuildLists();
}

function deletePack(pack){
    Vars.ui.showConfirm("Delete Texture Pack", "Delete '" + pack.displayName + "' (" + pack.id + ")?", run(() => {
        const idx = selectedOrder.indexOf(pack.id);
        const wasSelected = idx >= 0;
        if(wasSelected){
            selectedOrder.splice(idx, 1);
            saveSelection();
        }
        pack.file.delete();
        reloadPackList(true);
        if(wasSelected){
            applyActivePacks();
        }
        rebuildLists();
    }));
}

function buildPackCard(container, pack, cardW, isSelected, selIndex, selTotal){
    const iconSize = 58;
    const textW = Math.max(110, cardW - iconSize - (isSelected ? 148 : 112));

    container.table(Styles.black8, card => {
        card.margin(8).left();

        if(pack.iconTexture != null){
            card.add(new BorderImage(pack.iconTexture, 4).border(isSelected ? Pal.accent : Pal.gray))
                .size(iconSize).padRight(10);
        }else{
            card.image(Icon.image).size(iconSize).padRight(10);
        }

        card.table(info => {
            info.left().top().defaults().left();
            info.add("[accent]" + pack.displayName).ellipsis(true).width(textW).row();
            const desc = pack.description ? pack.description : "[gray]No description";
            info.add("[lightgray]" + desc).wrap().width(textW).padTop(2).row();
            info.add("[gray]" + pack.textureCount + " texture" + (pack.textureCount === 1 ? "" : "s")).padTop(2);
        }).growX().left().top();

        card.table(actions => {
            actions.right();
            if(isSelected){
                actions.button(Icon.left, Styles.clearNonei, run(() => movePackToAvailable(pack.id))).size(34).tooltip("Remove");
                actions.button(Icon.upOpen, Styles.clearNonei, run(() => shiftSelectedPack(selIndex, -1))).size(34)
                    .disabled(selIndex <= 0).tooltip("Higher priority");
                actions.button(Icon.downOpen, Styles.clearNonei, run(() => shiftSelectedPack(selIndex, 1))).size(34)
                    .disabled(selIndex >= selTotal - 1).tooltip("Lower priority");
                actions.row();
                actions.add().size(34);
                actions.add().size(34);
                actions.button(Icon.info, Styles.clearNonei, run(() => showPackInfoDialog(pack))).size(34).tooltip("Pack Info");
            }else{
                actions.button(Icon.rightOpenOut, Styles.clearNonei, run(() => movePackToSelected(pack.id))).size(36).tooltip("Select Pack");
                actions.button(Icon.info, Styles.clearNonei, run(() => showPackInfoDialog(pack))).size(36).tooltip("Pack Info");
                actions.button(Icon.trash, Styles.clearNonei, run(() => deletePack(pack))).size(36).tooltip("Delete Pack");
            }
        }).right();
    }).width(cardW).padBottom(6).row();
}

function buildDefaultCard(container, cardW){
    const iconSize = 58;
    const textW = Math.max(110, cardW - iconSize - 40);

    container.table(Styles.black8, card => {
        card.margin(8).left();
        card.add(new BorderImage(Core.atlas.find("router"), 4).border(Pal.gray)).size(iconSize).padRight(10);
        card.table(info => {
            info.left().top().defaults().left();
            info.add("[white]Default").ellipsis(true).width(textW).row();
            info.add("[lightgray]Built-in Mindustry v160 textures").wrap().width(textW).padTop(2);
        }).growX().left().top();
    }).width(cardW).padBottom(4).row();
}

function matchesFilter(pack){
    if(!filterQuery) return true;
    const q = filterQuery.toLowerCase();
    return pack.displayName.toLowerCase().indexOf(q) >= 0 ||
        pack.description.toLowerCase().indexOf(q) >= 0 ||
        pack.id.toLowerCase().indexOf(q) >= 0;
}

function getLayoutMetrics(){
    const uiW = Core.graphics.getWidth() / Scl.scl(1);
    const uiH = Core.graphics.getHeight() / Scl.scl(1);
    const sideBySide = uiW >= 820 && !Core.graphics.isPortrait();

    const colW = sideBySide
        ? Math.min(470, Math.max(340, (uiW - 100) / 2))
        : Math.min(520, Math.max(300, uiW - 40));
    const listH = sideBySide
        ? Math.min(500, Math.max(240, uiH - 250))
        : Math.min(250, Math.max(150, (uiH - 300) / 2));

    return {
        sideBySide: sideBySide,
        colW: colW,
        listH: listH,
        totalW: sideBySide ? colW * 2 + 16 : colW
    };
}

function rebuildLists(){
    if(listsContainer == null) return;
    listsContainer.clear();

    const m = getLayoutMetrics();

    const selectedPacks = [];
    const selectedSet = {};
    for(let i = 0; i < selectedOrder.length; i++){
        const p = getPackById(selectedOrder[i]);
        if(p != null){
            selectedPacks.push(p);
            selectedSet[p.id] = true;
        }
    }

    const availablePacks = [];
    for(let i = 0; i < allPacks.length; i++){
        if(!selectedSet[allPacks[i].id]){
            availablePacks.push(allPacks[i]);
        }
    }

    const buildAvailableColumn = parent => {
        parent.table(Styles.black6, col => {
            col.margin(10).top();
            col.add("[accent]Available (" + availablePacks.length + ")").padBottom(8).row();
            const pane = col.pane(list => {
                list.top();
                let count = 0;
                for(let i = 0; i < availablePacks.length; i++){
                    if(!matchesFilter(availablePacks[i])) continue;
                    buildPackCard(list, availablePacks[i], m.colW - 28, false, -1, 0);
                    count++;
                }
                if(count === 0){
                    list.add("[lightgray]" + (availablePacks.length === 0
                        ? "No available texture packs.\nClick 'Import Pack' to load a .zip."
                        : "No matching packs.")).pad(16).center();
                }
            }).with(sp => sp.setScrollingDisabled(true, false))
                .update(s => { availScroll = s.getScrollY(); })
                .size(m.colW - 16, m.listH).get();
            pane.setScrollYForce(availScroll);
        }).width(m.colW);
    };

    const buildSelectedColumn = parent => {
        parent.table(Styles.black6, col => {
            col.margin(10).top();
            col.add("[accent]Selected (" + selectedPacks.length + ")").padBottom(8).row();
            const pane = col.pane(list => {
                list.top();
                for(let i = 0; i < selectedPacks.length; i++){
                    buildPackCard(list, selectedPacks[i], m.colW - 28, true, i, selectedPacks.length);
                }
                buildDefaultCard(list, m.colW - 28);
            }).with(sp => sp.setScrollingDisabled(true, false))
                .update(s => { selScroll = s.getScrollY(); })
                .size(m.colW - 16, m.listH).get();
            pane.setScrollYForce(selScroll);
        }).width(m.colW);
    };

    listsContainer.table(columns => {
        buildAvailableColumn(columns);
        if(m.sideBySide){
            columns.add().width(16);
        }else{
            columns.row();
            columns.add().height(10).row();
        }
        buildSelectedColumn(columns);
    }).row();

    listsContainer.add("[lightgray]" + lastApplyStats.packs + " pack" + (lastApplyStats.packs === 1 ? "" : "s") +
        " active  •  " + lastApplyStats.applied + " texture" + (lastApplyStats.applied === 1 ? "" : "s") + " applied" +
        (lastApplyStats.skipped > 0 ? "  •  " + lastApplyStats.skipped + " unmatched" : ""))
        .padTop(8).row();
}

function rebuildSelectorUI(){
    if(selectorDialog == null) return;

    const cont = selectorDialog.cont;
    cont.clear();

    const m = getLayoutMetrics();

    cont.table(search => {
        search.image(Icon.zoom).padRight(8);
        const field = search.field(filterQuery, cons(val => {
            filterQuery = val;
            rebuildLists();
        })).growX().get();
        field.setMessageText("Search texture packs...");
    }).width(m.totalW).padBottom(8).row();

    listsContainer = cont.table().get();
    cont.row();
    rebuildLists();
}

function getSelectorDialog(){
    if(selectorDialog != null) return selectorDialog;

    selectorDialog = new BaseDialog("Texture Packs");
    selectorDialog.onResize(run(() => rebuildSelectorUI()));

    selectorDialog.buttons.defaults().size(Vars.mobile ? 150 : 175, 64).pad(4);
    selectorDialog.buttons.button("Done", Icon.left, run(() => selectorDialog.hide()));
    selectorDialog.buttons.button("Import Pack", Icon.add, run(() => {
        FileChooser.open("zip").title("Import Texture Pack (.zip)").submit(cons(file => {
            Core.app.post(run(() => importPackFile(file)));
        }));
    }));
    selectorDialog.buttons.button("Reload", Icon.refresh, run(() => {
        reloadPackList(true);
        applyActivePacks();
        rebuildLists();
    }));
    if(!Vars.mobile){
        selectorDialog.buttons.button("Open Folder", Icon.folder, run(() => {
            Core.app.openFolder(getPacksDir().absolutePath());
        }));
    }

    selectorDialog.addCloseListener();
    selectorDialog.shown(run(() => {
        reloadPackList(true);
        rebuildSelectorUI();
    }));

    return selectorDialog;
}

function openTexturesDialog(){
    getSelectorDialog().show();
}

// Apply saved texture packs right before content.load() and MenuRenderer creation.
Events.on(ContentInitEvent, () => {
    loadSavedSelection();
    reloadPackList(false);
    applyActivePacks();
});

// Add the "Textures" button above Quit on the start menu once UI is initialized.
Events.on(ClientLoadEvent, () => {
    Vars.ui.menufrag.addButton("Textures", Icon.image, () => openTexturesDialog());
    Events.fire(new ResizeEvent());
});

Events.on(DisposeEvent, () => {
    disposePackIcons();
    disposeActiveTextures();
});
