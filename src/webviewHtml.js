// @ts-check
'use strict';

const crypto = require('crypto');
const vscode = require('vscode');

/**
 * 產生現代化雙欄設計的知識卡庫 Webview HTML
 * - 預設語言為英文 ('en')，頂端支援一鍵即時切換 English / 中文 ('zh-TW')
 * - 預設 3 : 1 比例（左 75% 建立／編輯知識卡、右 25% 卡庫基本資訊 + 查看／搜尋知識卡），中間分界線可自由拖曳
 * - 編輯卡片時提供高對比翠綠色顯眼「＋ 建立新知識卡 / + Create New Card」按鈕
 *
 * @param {{
 *   webview: vscode.Webview,
 *   extensionUri: vscode.Uri,
 *   initialLang?: 'en' | 'zh-TW'
 * }} params
 * @returns {string}
 */
function buildKnowledgeCardsHtml(params) {
  const { webview, extensionUri, initialLang = 'en' } = params;
  const nonce = crypto.randomBytes(16).toString('base64');
  const htmlLang = initialLang === 'zh-TW' ? 'zh-Hant' : 'en';

  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'webview.css'));
  const i18nScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'i18n.js'));
  const tableScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'tableNormalizer.js'));
  const mdScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'markdownDom.js'));
  const imeScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'ime.js'));
  const appScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'webview.js'));

  return `<!DOCTYPE html>
<html lang="${htmlLang}" data-ui-lang="${initialLang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <title>Knowledge Cards</title>
  <link rel="stylesheet" href="${cssUri}">
</head>
<body>
  <div class="app-shell">
    <!-- Top Studio Bar -->
    <header class="top-header">
      <div class="brand-group">
        <div class="brand-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="3" y="5" width="14" height="16" rx="2.5"></rect>
            <path d="M7 5V3.8A1.8 1.8 0 0 1 8.8 2h9.4A1.8 1.8 0 0 1 20 3.8v12.4a1.8 1.8 0 0 1-1.8 1.8H17"></path>
            <line x1="7" y1="10" x2="13" y2="10"></line>
            <line x1="7" y1="14" x2="11" y2="14"></line>
          </svg>
        </div>
        <div class="deck-heading-group">
          <div class="title-row">
            <h1 id="header-title">Knowledge Cards</h1>
            <span id="header-ext-badge" class="ext-badge">.kcards</span>
            <button type="button" id="btn-storage-folder" class="folder-pill" aria-label="Configure unified storage folder">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path>
              </svg>
              <span id="storage-folder-label">knowledge-cards</span>
            </button>
          </div>
        </div>
      </div>

      <div class="header-controls">
        <!-- Language Switcher (Default: EN, Switchable to 中文) -->
        <div id="lang-switcher" class="segmented-control lang-capsule" role="group" aria-label="Switch plugin language (English / 中文)">
          <button type="button" id="lang-en-btn" class="seg-btn" aria-pressed="${initialLang !== 'zh-TW'}">EN</button>
          <button type="button" id="lang-zh-btn" class="seg-btn" aria-pressed="${initialLang === 'zh-TW'}">中文</button>
        </div>

        <!-- Built-in Offline Chinese IME Capsule -->
        <div class="ime-capsule" role="group" aria-label="Built-in Chinese IME">
          <input type="checkbox" id="ime-enable-toggle" class="visually-hidden" checked>
          <label for="ime-enable-toggle" class="ime-toggle-label">
            <span class="ime-switch-track" aria-hidden="true">
              <span class="ime-switch-thumb"></span>
            </span>
            <span id="ime-toggle-text">Chinese IME</span>
          </label>
          <div id="ime-subcontrols" class="ime-subcontrols">
            <button type="button" id="ime-mode-btn" class="ime-mini-btn ime-mode-active" aria-label="Toggle Chinese / English mode (Shift)">中</button>
            <label for="ime-scheme-select" id="ime-scheme-sr-label" class="visually-hidden">Select Chinese input scheme</label>
            <select id="ime-scheme-select" class="ime-scheme-select">
              <option id="opt-scheme-zhuyin" value="zhuyin">Zhuyin</option>
              <option id="opt-scheme-pinyin" value="pinyin">Pinyin</option>
              <option id="opt-scheme-cangjie" value="cangjie">Cangjie</option>
            </select>
            <button type="button" id="ime-width-btn" class="ime-mini-btn" aria-label="Toggle Full / Half width (Shift+Space)">Half</button>
          </div>
        </div>

        <div class="action-cluster">
          <button type="button" id="btn-copy-path" class="btn btn-ghost">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
            </svg>
            <span id="lbl-copy-path">Copy Path</span>
          </button>
          <button type="button" id="btn-review-mode" class="btn btn-ghost">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"></path>
              <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"></path>
            </svg>
            <span id="lbl-review-mode">Flashcards</span>
          </button>
          <button type="button" id="btn-open-json" class="btn btn-ghost">{ } JSON</button>
          <button type="button" id="btn-delete-deck" class="btn btn-danger-ghost">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="3 6 5 6 21 6"></polyline>
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
              <path d="M10 11v6"></path>
              <path d="M14 11v6"></path>
            </svg>
            <span id="lbl-delete-deck">Delete Library</span>
          </button>
        </div>
      </div>
    </header>

    <div id="error-banner" class="error-banner" role="alert" hidden>
      <span id="error-banner-text"></span>
      <button type="button" id="btn-fix-json" class="btn">Open Raw JSON to Fix</button>
    </div>

    <main class="main-content">
      <!-- Default 3 : 1 Draggable Split View -->
      <div id="studio-view" class="studio-view">
        <!-- LEFT PANE (Default 75%): Create / Edit Knowledge Card -->
        <section id="left-editor-pane" class="card-editor-pane" data-mode="create" aria-label="Create and Edit Knowledge Card">
          <div class="editor-studio-card">
            <div class="editor-toolbar">
              <div class="editor-mode-info">
                <div class="title-row">
                  <span id="mode-pill-indicator" class="mode-pill" data-mode="create">NEW CARD</span>
                  <h2 id="editor-pane-heading" class="pane-heading">Create Knowledge Card</h2>
                  <!-- 編輯模式下極度顯眼的翠綠色「＋ 切換為建立新卡 / + Create New Card」主按鈕 -->
                  <button type="button" id="btn-switch-create" class="btn btn-create-cta" hidden>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <circle cx="12" cy="12" r="10"></circle>
                      <line x1="12" y1="8" x2="12" y2="16"></line>
                      <line x1="8" y1="12" x2="16" y2="12"></line>
                    </svg>
                    <span id="lbl-switch-create">＋ Create New Card</span>
                  </button>
                  <span id="dirty-badge" class="dirty-indicator" hidden>● Unsaved changes</span>
                </div>
                <div id="timestamps-bar" class="timestamps-bar" hidden>
                  <span id="card-created-at">Created: —</span>
                  <span class="meta-dot" aria-hidden="true">·</span>
                  <span id="card-updated-at">Updated: —</span>
                </div>
              </div>

              <div class="header-controls">
                <button type="button" id="btn-reset-create" class="btn btn-ghost">Clear</button>
                <button type="button" id="btn-move-card" class="btn btn-ghost" hidden>⇄ Move to Library</button>
                <button type="button" id="btn-delete-card" class="btn btn-danger-ghost" hidden>Delete Card</button>
                <button type="submit" form="card-edit-form" id="btn-save-card" class="btn btn-primary">＋ Add to Library (Ctrl+S)</button>
              </div>
            </div>

            <form id="card-edit-form" class="editor-form">
              <div class="hero-title-row">
                <div class="hero-title-field">
                  <label for="edit-card-title" id="lbl-card-title-sr" class="visually-hidden">Card Title (Required)</label>
                  <input
                    type="text"
                    id="edit-card-title"
                    name="title"
                    class="hero-title-input"
                    required
                    maxlength="200"
                    placeholder="Enter card title (e.g., AXI4 Write Channel Handshake)…"
                  >
                </div>
                <div class="pin-pill-wrap">
                  <input type="checkbox" id="edit-card-pinned" name="pinned" class="visually-hidden">
                  <label for="edit-card-pinned" class="pin-pill-label">
                    <span class="pin-star-icon" aria-hidden="true">★</span>
                    <span id="lbl-pin-star">Pin Star</span>
                  </label>
                </div>
              </div>

              <div class="meta-strip">
                <div class="meta-chip-input">
                  <label for="edit-card-tags" class="meta-inline-label">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"></path>
                      <line x1="7" y1="7" x2="7.01" y2="7"></line>
                    </svg>
                    <span id="lbl-tags">Tags</span>
                  </label>
                  <input
                    type="text"
                    id="edit-card-tags"
                    name="tags"
                    class="meta-bare-input"
                    placeholder="Comma-separated, e.g., Verilog, AXI, Timing"
                  >
                </div>

                <div class="meta-chip-input">
                  <label for="edit-card-source" class="meta-inline-label">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path>
                      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path>
                    </svg>
                    <span id="lbl-source">Source</span>
                  </label>
                  <input
                    type="text"
                    id="edit-card-source"
                    name="source"
                    class="meta-bare-input"
                    placeholder="File & lines, e.g., rtl/axi_master.v:42-68"
                  >
                  <button type="button" id="btn-open-source" class="source-jump-pill" hidden>↗ Open</button>
                </div>
              </div>

              <div class="workbench-frame">
                <div class="workbench-bar">
                  <div class="workbench-tools">
                    <label for="edit-card-content" id="lbl-workbench-title" class="workbench-title">Card Notes</label>
                    <span class="workbench-divider" aria-hidden="true"></span>
                    <button type="button" id="btn-undo" class="tool-chip" aria-label="Undo last step (Ctrl+Z)" disabled>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M3 7v6h6"></path>
                        <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"></path>
                      </svg>
                      <span id="lbl-undo">Undo</span>
                    </button>
                    <button type="button" id="btn-redo" class="tool-chip" aria-label="Redo next step (Ctrl+Y)" disabled>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M21 7v6h-6"></path>
                        <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7"></path>
                      </svg>
                      <span id="lbl-redo">Redo</span>
                    </button>
                    <button type="button" id="btn-normalize-tables" class="tool-chip">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect>
                        <line x1="3" y1="9" x2="21" y2="9"></line>
                        <line x1="3" y1="15" x2="21" y2="15"></line>
                        <line x1="12" y1="3" x2="12" y2="21"></line>
                      </svg>
                      <span id="lbl-fix-table">Fix / Align Tables</span>
                    </button>
                  </div>

                  <div class="segmented-control" role="group" aria-label="Editor layout">
                    <button type="button" id="layout-edit-btn" class="seg-btn" aria-pressed="false">Edit</button>
                    <button type="button" id="layout-split-btn" class="seg-btn" aria-pressed="true">Split</button>
                    <button type="button" id="layout-preview-btn" class="seg-btn" aria-pressed="false">Preview</button>
                  </div>
                </div>

                <div id="content-workspace" class="content-workspace" data-layout="split">
                  <textarea
                    id="edit-card-content"
                    name="content"
                    class="content-textarea"
                    placeholder="Write Markdown notes, code snippets, or paste tables from Claude Code CLI / ChipAgents (auto-aligned)…"
                  ></textarea>
                  <div id="card-markdown-preview" class="markdown-preview markdown-body" aria-label="Markdown Preview"></div>
                </div>
              </div>
            </form>
          </div>
        </section>

        <!-- Center Draggable Splitter (Default 3:1) -->
        <div
          id="pane-splitter"
          class="pane-splitter"
          role="separator"
          aria-orientation="vertical"
          aria-label="Drag to resize editor and browser panes (double-click to reset 3:1 ratio)"
          aria-valuemin="32"
          aria-valuemax="85"
          aria-valuenow="75"
          tabindex="0"
        >
          <span class="splitter-grip" aria-hidden="true"></span>
        </div>

        <!-- RIGHT PANE (Default 25%): Library Overview + Browse & Search -->
        <aside id="right-browser-pane" class="cards-browser-pane" aria-label="Library Overview and Card Search">
          <details id="deck-info-panel" class="deck-info-panel" open>
            <summary class="deck-info-summary">
              <span class="deck-info-summary-title">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10"></circle>
                  <line x1="12" y1="16" x2="12" y2="12"></line>
                  <line x1="12" y1="8" x2="12.01" y2="8"></line>
                </svg>
                <span id="lbl-deck-info-summary">Library Overview</span>
              </span>
              <span class="deck-info-chevron" aria-hidden="true">▾</span>
            </summary>

            <div class="deck-info-body">
              <div class="deck-info-head">
                <div class="deck-info-titles">
                  <div id="info-deck-name" class="deck-info-name">Knowledge Cards</div>
                  <p id="info-deck-desc" class="deck-info-desc">No description yet</p>
                </div>
                <div class="deck-info-actions">
                  <button type="button" id="btn-edit-deck" class="btn btn-sm btn-ghost">✎ Edit</button>
                  <button type="button" id="btn-move-deck" class="btn btn-sm btn-ghost">⇄ Move</button>
                </div>
              </div>

              <div class="deck-stats-grid">
                <div class="stat-tile">
                  <span class="stat-value" id="info-stat-total">0</span>
                  <span class="stat-label" id="lbl-stat-total">Total Cards</span>
                </div>
                <div class="stat-tile">
                  <span class="stat-value" id="info-stat-pinned">0</span>
                  <span class="stat-label" id="lbl-stat-pinned">★ Pinned</span>
                </div>
                <div class="stat-tile">
                  <span class="stat-value" id="info-stat-tags">0</span>
                  <span class="stat-label" id="lbl-stat-tags"># Tags</span>
                </div>
              </div>

              <dl class="deck-meta-dl">
                <div class="deck-meta-row">
                  <dt id="lbl-meta-path">Location</dt>
                  <dd id="info-deck-path" class="mono-text">—</dd>
                </div>
                <div class="deck-meta-row">
                  <dt id="lbl-meta-created">Created</dt>
                  <dd id="info-deck-created">—</dd>
                </div>
                <div class="deck-meta-row">
                  <dt id="lbl-meta-updated">Updated</dt>
                  <dd id="info-deck-updated">—</dd>
                </div>
              </dl>
            </div>
          </details>

          <div class="browser-section-head">
            <h2 class="pane-heading">
              <span id="lbl-browser-heading">Browse &amp; Search</span>
              <span id="cards-count-badge" class="ext-badge">0</span>
            </h2>
            <div class="segmented-control" role="group" aria-label="Card list density">
              <button type="button" id="view-compact-btn" class="seg-btn" aria-pressed="true">Compact</button>
              <button type="button" id="view-expanded-btn" class="seg-btn" aria-pressed="false">Expanded</button>
            </div>
          </div>

          <search class="search-panel">
            <div class="search-input-box">
              <svg class="search-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <circle cx="11" cy="11" r="8"></circle>
                <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
              </svg>
              <label for="card-search-input" class="visually-hidden">Search cards</label>
              <input
                type="search"
                id="card-search-input"
                class="search-field"
                placeholder="Search title, content, tags…"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
              >
            </div>
            <div class="filter-row">
              <div>
                <label for="tag-filter-select" class="visually-hidden">Filter by tag</label>
                <select id="tag-filter-select" class="select select-compact">
                  <option value="">All Tags</option>
                </select>
              </div>
              <div>
                <label for="sort-select" class="visually-hidden">Sort order</label>
                <select id="sort-select" class="select select-compact">
                  <option id="opt-sort-updated" value="updated">Sort: Updated</option>
                  <option id="opt-sort-created" value="created">Sort: Created</option>
                  <option id="opt-sort-title" value="title">Sort: Title</option>
                </select>
              </div>
            </div>
          </search>

          <ul id="card-list" class="card-list" aria-label="Knowledge Cards"></ul>
        </aside>
      </div>
    </main>
  </div>

  <!-- Modal Dialog 1: Edit Library Info -->
  <dialog id="edit-deck-dialog" aria-labelledby="edit-deck-dialog-title">
    <h1 id="edit-deck-dialog-title">Edit Library Information</h1>
    <form id="edit-deck-form" method="dialog" class="dialog-form">
      <div class="field-group">
        <label for="deck-name-input" id="lbl-deck-name-input">Library Name *</label>
        <input type="text" id="deck-name-input" name="name" class="input" required autofocus maxlength="120">
      </div>
      <div class="field-group">
        <label for="deck-desc-input" id="lbl-deck-desc-input">Description</label>
        <textarea id="deck-desc-input" name="description" class="textarea" rows="3" placeholder="Describe the study topic, project, or purpose of this library…"></textarea>
      </div>
      <div class="dialog-actions">
        <button type="submit" id="btn-edit-deck-cancel" value="cancel" formnovalidate class="btn btn-ghost">Cancel</button>
        <button type="submit" id="btn-edit-deck-save" value="save" class="btn btn-primary">Save Info</button>
      </div>
    </form>
  </dialog>

  <!-- Modal Dialog 2: Move Card to Another Library -->
  <dialog id="move-card-dialog" aria-labelledby="move-card-dialog-title">
    <h1 id="move-card-dialog-title">Move Card to Another Library</h1>
    <form id="move-card-form" method="dialog" class="dialog-form">
      <div class="field-group">
        <label for="move-target-select" id="lbl-move-target">Target Knowledge Card Library (.kcards)</label>
        <select id="move-target-select" class="select" autofocus></select>
      </div>
      <div id="new-target-deck-group" class="field-group" hidden>
        <label for="new-target-deck-name" id="lbl-new-target-name">New Library Name *</label>
        <input type="text" id="new-target-deck-name" class="input" placeholder="e.g., Digital IC Timing Notes">
        <p id="lbl-new-target-hint" class="hint-text">A new .kcards file will be created in your unified storage folder.</p>
      </div>
      <div class="dialog-actions">
        <button type="submit" id="btn-move-card-cancel" value="cancel" formnovalidate class="btn btn-ghost">Cancel</button>
        <button type="submit" id="btn-move-card-confirm" value="move" class="btn btn-primary">Move Card</button>
      </div>
    </form>
  </dialog>

  <!-- Modal Dialog 3: Confirm Delete -->
  <dialog id="confirm-delete-dialog" aria-labelledby="confirm-delete-title">
    <h1 id="confirm-delete-title">Confirm Delete</h1>
    <p id="confirm-delete-desc" class="hint-text"></p>
    <form method="dialog" class="dialog-actions">
      <button type="submit" id="btn-confirm-cancel" value="cancel" class="btn btn-ghost" autofocus>Cancel</button>
      <button type="submit" id="btn-confirm-delete" value="confirm" class="btn btn-danger">Delete</button>
    </form>
  </dialog>

  <!-- Modal Dialog 4: Flashcard Review Mode -->
  <dialog id="review-dialog" class="review-dialog" aria-labelledby="review-dialog-title">
    <div class="review-top-row">
      <h1 id="review-dialog-title">Flashcard Review</h1>
      <span id="review-progress-text" class="ext-badge">1 / 1</span>
    </div>
    <div class="review-card-box">
      <h2 id="review-card-title" class="review-question-title"></h2>
      <div id="review-card-tags" class="tag-list"></div>
      <hr>
      <div id="review-answer-placeholder" class="review-placeholder">
        <p id="lbl-review-prompt">Recall the key points of this card first, then click "Reveal Answer" (or press Space) to check.</p>
      </div>
      <div id="review-card-answer" class="markdown-body review-answer-body" hidden></div>
    </div>
    <div class="review-controls">
      <button type="button" id="btn-review-prev" class="btn btn-ghost">← Prev</button>
      <button type="button" id="btn-review-flip" class="btn btn-primary" autofocus>Reveal Answer (Space)</button>
      <button type="button" id="btn-review-next" class="btn btn-ghost">Next →</button>
      <button type="button" id="btn-review-edit" class="btn btn-ghost">Edit Card</button>
      <form method="dialog">
        <button type="submit" id="btn-review-close" value="close" class="btn btn-ghost">Finish</button>
      </form>
    </div>
  </dialog>

  <div id="toast-status" class="toast-status" role="status" aria-live="polite" hidden></div>

  <script nonce="${nonce}" src="${i18nScriptUri}"></script>
  <script nonce="${nonce}" src="${tableScriptUri}"></script>
  <script nonce="${nonce}" src="${mdScriptUri}"></script>
  <script nonce="${nonce}" src="${imeScriptUri}"></script>
  <script nonce="${nonce}" src="${appScriptUri}"></script>
</body>
</html>`;
}

module.exports = {
  buildKnowledgeCardsHtml,
};
