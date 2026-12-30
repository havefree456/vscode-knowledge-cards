# Knowledge Cards (`.kcards` Study Library)

A VS Code extension for capturing, organizing, and reviewing study & engineering notes using plain-text UTF-8 JSON **`.kcards`** libraries under a unified folder. Completely offline-ready, making `.kcards` files easy to reference directly from **Claude Code CLI**, **ChipAgents**, or scripts.

## Key Features

1. **Bilingual Interface (Default: English, 1-Click Switch to 繁體中文)**
   - Defaults to **English (`en`)** and can be switched instantaneously between **`EN`** and **`中文`** via the top header toggle, the Activity Bar globe icon (`Switch Language`), or `knowledgeCards.language`.
2. **Spacious 3 : 1 Draggable Split Studio & Library Overview**
   - **Left Authoring Studio (Default 75%)**: Full-height Markdown & code authoring workspace with live preview, prominent **`＋ Create New Card`** emerald CTA button when editing existing cards, and 1-click source file/line jump (`rtl/axi.v:42-68`).
   - **Draggable Center Divider**: Drag smoothly to resize panes anytime; double-click to reset back to **3 : 1**.
   - **Right Browser & Library Overview (Default 25%)**: Displays library basic information (name, description, total/pinned/tag counts, location, created & updated timestamps) alongside instant search, tag filtering, and Compact / Expanded reading modes.
3. **Built-in Offline Chinese IME with `Ctrl+Z` / `Ctrl+Y` (RHEL 8.8 Ready)**
   - Built-in Zhuyin (Daqian phrase conversion), Pinyin, and Cangjie input directly inside Webview inputs (toggle switch enabled by default; `Shift` toggles ZH/EN, `Ctrl+Shift+Space` or double-`Ctrl` cycles schemes).
   - Full **`Ctrl+Z` (Undo)** and **`Ctrl+Y` / `Ctrl+Shift+Z` (Redo)** support across both active IME composing steps and committed field edits / table pastes on Linux (RHEL 8), Windows, and macOS.
4. **Unified Folder Management & CLI / Web Table Auto-Repair**
   - Stores all `.kcards` libraries under `knowledge-cards/` by default (customizable to any subfolder or cross-workspace shared path, with optional 1-click migration).
   - Automatically converts and CJK-aligns Unicode box-drawing tables pasted from **Claude Code CLI** (including wrapped multi-line cells and hard-wrapped terminal lines) as well as HTML `<table>`, TSV, and EDA underlined tables from **ChipAgents**.

## Development & Packaging

```bash
npm run build-ime # Bundle offline Chinese IME + Undo/Redo engine (media/ime.js)
npm run check     # Strict TypeScript (@ts-check) validation
npm test          # Run unit & manifest integrity tests
npm run package   # Build .vsix package
```
