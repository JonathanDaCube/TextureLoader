# TextureLoader

A Mindustry v160 mod that adds a **Textures** button above **Quit** on the start menu and opens a Minecraft-style `.zip` texture pack selector.

## Features

- **Textures** menu button placed directly above **Quit** on the start menu.
- Minecraft-style dual-pane selector (**Available** and **Selected** texture packs, plus the built-in **Default** base layer).
- **Import Pack** button to import `.zip` texture packs via file picker into `texture-packs/`.
- Layer ordering (move packs up/down in **Selected**; top pack has highest priority).
- Live texture replacement in `Core.atlas` and automatic re-application on startup (`ContentInitEvent`).
- Pack details viewer displaying `pack-icon.png`, `pack-data.json`, and the pack's `.text` file.

## Texture Pack `.zip` Format

Each `.zip` texture pack must contain:

1. `pack-icon.png` — Icon displayed for the pack in the selector.
2. `pack-data.json` — Pack metadata containing `displayName` and `description`:
   ```json
   {
     "displayName": "My Texture Pack",
     "description": "Custom sprites for Duo and Blast Drill."
   }
   ```
3. A `.text` file (for example `pack.text` or `info.text`).
4. Texture `.png` files named after Mindustry atlas regions (for example `duo.png`, `blast-drill.png`, `blast-drill-top.png`, `item-copper.png`), either at the root or inside subfolders such as `sprites/`.

