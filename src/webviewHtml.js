// @ts-check
'use strict';

const crypto = require('crypto');
const vscode = require('vscode');

/**
 * 產生符合嚴格 CSP 與 Modern Web Guidance 語意規範的知識卡庫 Webview HTML
 * - 版面配置：左側「建立／編輯知識卡」、右側「查看／搜尋知識卡」
 * - 內建離線中文輸入法控制列（預設啟用，支援 RHEL 8.8）
 * - 內建 Claude Code CLI / ChipAgents 表格修復與 GFM 表格渲染
 *
 * @param {{
 *   webview: vscode.Webview,
 *   extensionUri: vscode.Uri
 * }} params
 * @returns {string}
 */
function buildKnowledgeCardsHtml(params) {
  const { webview, extensionUri } = params;
  const nonce = crypto.randomBytes(16).toString('base64');

  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'webview.css'));
  const tableScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'tableNormalizer.js'));
  const mdScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'markdownDom.js'));
  const imeScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'ime.js'));
  const appScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'webview.js'));

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <title>知識卡庫</title>
  <link rel="stylesheet" href="${cssUri}">
</head>
<body>
  <div class="app-shell">
    <header class="top-header">
      <div class="deck-heading-group">
        <div class="title-row">
          <h1 id="header-title">知識卡庫</h1>
          <span id="header-ext-badge" class="ext-badge">.kcards</span>
          <button type="button" id="btn-storage-folder" class="folder-pill" aria-label="設定統一存放資料夾">📁 knowledge-cards</button>
        </div>
        <div id="header-subtitle" class="deck-subtitle"></div>
      </div>

      <div class="header-controls">
        <!-- 內建離線中文輸入法開關與快速控制（解決 RHEL 8.8 無法輸入中文，預設啟用） -->
        <div class="ime-toolbar" role="group" aria-label="內建中文輸入法控制">
          <div class="ime-switch-wrap">
            <input type="checkbox" id="ime-enable-toggle" checked>
            <label for="ime-enable-toggle">中文輸入</label>
          </div>
          <div id="ime-subcontrols" class="ime-subcontrols">
            <button type="button" id="ime-mode-btn" class="ime-mini-btn ime-mode-active" aria-label="切換中英文 (Shift)">中</button>
            <label for="ime-scheme-select" class="visually-hidden">選擇中文輸入法方案</label>
            <select id="ime-scheme-select" class="ime-scheme-select">
              <option value="zhuyin">注音</option>
              <option value="pinyin">拼音</option>
              <option value="cangjie">倉頡</option>
            </select>
            <button type="button" id="ime-width-btn" class="ime-mini-btn" aria-label="切換全形半形 (Shift+Space)">半</button>
          </div>
        </div>

        <button type="button" id="btn-copy-path" class="btn">📋 複製路徑</button>
        <button type="button" id="btn-review-mode" class="btn">🎓 翻卡複習</button>
        <button type="button" id="btn-edit-deck" class="btn">✎ 卡庫資訊</button>
        <button type="button" id="btn-move-deck" class="btn">⇄ 移動卡庫</button>
        <button type="button" id="btn-open-json" class="btn">{ } JSON</button>
        <button type="button" id="btn-delete-deck" class="btn btn-danger">刪除卡庫</button>
      </div>
    </header>

    <div id="error-banner" class="error-banner" role="alert" hidden>
      <span id="error-banner-text"></span>
      <button type="button" id="btn-fix-json" class="btn">開啟 JSON 純文字修復</button>
    </div>

    <main class="main-content">
      <div id="studio-view" class="studio-view">
        <!-- 左側區塊：建立／編輯知識卡 -->
        <section class="card-editor-pane" aria-label="建立與編輯知識卡">
          <div class="editor-toolbar">
            <div class="editor-mode-info">
              <div class="title-row">
                <h2 id="editor-pane-heading" class="pane-heading">＋ 建立新知識卡</h2>
                <span id="dirty-badge" class="dirty-indicator" hidden>● 尚未儲存修改</span>
              </div>
              <div id="timestamps-bar" class="timestamps-bar" hidden>
                <span id="card-created-at">建立時間：—</span>
                <span id="card-updated-at">上次修改：—</span>
              </div>
            </div>

            <div class="header-controls">
              <button type="button" id="btn-switch-create" class="btn" hidden>＋ 切換為建立新卡</button>
              <button type="button" id="btn-reset-create" class="btn">清空欄位</button>
              <button type="submit" form="card-edit-form" id="btn-save-card" class="btn btn-primary">＋ 新增至卡庫 (Ctrl+S)</button>
              <button type="button" id="btn-move-card" class="btn" hidden>⇄ 移至其他卡庫</button>
              <button type="button" id="btn-delete-card" class="btn btn-danger" hidden>刪除卡片</button>
            </div>
          </div>

          <form id="card-edit-form" class="editor-form">
            <div class="field-group">
              <label for="edit-card-title">知識卡標題 *</label>
              <input
                type="text"
                id="edit-card-title"
                name="title"
                class="input"
                required
                maxlength="200"
                placeholder="輸入知識卡標題（例如：AXI4 Write Channel 握手機制）"
              >
            </div>

            <div class="meta-grid">
              <div class="field-group">
                <label for="edit-card-tags">分類標籤（以逗號分隔）</label>
                <input
                  type="text"
                  id="edit-card-tags"
                  name="tags"
                  class="input"
                  placeholder="例如：Verilog, AXI, 時序收斂"
                >
              </div>

              <div class="field-group">
                <label for="edit-card-source">學習來源／檔案行號</label>
                <div class="source-input-row">
                  <input
                    type="text"
                    id="edit-card-source"
                    name="source"
                    class="input"
                    placeholder="例如：rtl/axi_master.v:42-68"
                  >
                  <button type="button" id="btn-open-source" class="btn btn-sm" hidden>↗ 跳轉</button>
                </div>
              </div>

              <div class="checkbox-row">
                <input type="checkbox" id="edit-card-pinned" name="pinned">
                <label for="edit-card-pinned">★ 置頂重點</label>
              </div>
            </div>

            <div class="field-group content-field-group">
              <div class="content-header-row">
                <label for="edit-card-content">知識卡內文（支援 Markdown 與 Claude CLI／ChipAgents 表格貼上自動修復）</label>
                <div class="header-controls">
                  <button type="button" id="btn-normalize-tables" class="btn btn-sm">⊞ 修復／對齊表格</button>
                  <div class="mode-tabs" role="group" aria-label="內文編輯預覽版面">
                    <button type="button" id="layout-edit-btn" class="tab-btn btn-sm" aria-pressed="false">純編輯</button>
                    <button type="button" id="layout-split-btn" class="tab-btn btn-sm" aria-pressed="true">並排預覽</button>
                    <button type="button" id="layout-preview-btn" class="tab-btn btn-sm" aria-pressed="false">純預覽</button>
                  </div>
                </div>
              </div>

              <div id="content-workspace" class="content-workspace" data-layout="split">
                <textarea
                  id="edit-card-content"
                  name="content"
                  class="textarea content-textarea"
                  placeholder="輸入學習筆記重點、程式碼或直接貼上 Claude Code CLI／ChipAgents 的表格…"
                ></textarea>
                <div id="card-markdown-preview" class="markdown-preview markdown-body" aria-label="Markdown 渲染預覽"></div>
              </div>
            </div>
          </form>
        </section>

        <!-- 右側區塊：查看／搜尋知識卡 -->
        <aside class="cards-browser-pane" aria-label="查看與搜尋知識卡">
          <div class="browser-header-bar">
            <h2 class="pane-heading">🔍 查看／搜尋知識卡 <span id="cards-count-badge" class="ext-badge">0</span></h2>
            <div class="mode-tabs" role="group" aria-label="知識卡清單檢視密度">
              <button type="button" id="view-compact-btn" class="tab-btn btn-sm" aria-pressed="true">摘要清單</button>
              <button type="button" id="view-expanded-btn" class="tab-btn btn-sm" aria-pressed="false">展開閱讀</button>
            </div>
          </div>

          <search class="search-panel">
            <div class="search-row">
              <label for="card-search-input" class="visually-hidden">搜尋知識卡標題、內文、標籤或來源</label>
              <input
                type="search"
                id="card-search-input"
                class="input"
                placeholder="搜尋知識卡標題、內文、標籤、來源…"
                autocorrect="off"
                autocapitalize="none"
                spellcheck="false"
              >
            </div>
            <div class="filter-row">
              <div>
                <label for="tag-filter-select" class="visually-hidden">依標籤篩選</label>
                <select id="tag-filter-select" class="select">
                  <option value="">所有標籤</option>
                </select>
              </div>
              <div>
                <label for="sort-select" class="visually-hidden">排序方式</label>
                <select id="sort-select" class="select">
                  <option value="updated">排序：上次修改</option>
                  <option value="created">排序：建立時間</option>
                  <option value="title">排序：標題名稱</option>
                </select>
              </div>
            </div>
          </search>

          <ul id="card-list" class="card-list" aria-label="知識卡清單"></ul>
        </aside>
      </div>
    </main>
  </div>

  <!-- 原生 Modal Dialog 1：編輯知識卡庫資訊 -->
  <dialog id="edit-deck-dialog" aria-labelledby="edit-deck-dialog-title">
    <h1 id="edit-deck-dialog-title">編輯知識卡庫名稱與說明</h1>
    <form id="edit-deck-form" method="dialog" class="editor-form">
      <div class="field-group">
        <label for="deck-name-input">知識卡庫名稱 *</label>
        <input type="text" id="deck-name-input" name="name" class="input" required autofocus maxlength="120">
      </div>
      <div class="field-group">
        <label for="deck-desc-input">知識卡庫說明</label>
        <textarea id="deck-desc-input" name="description" class="textarea" rows="3" placeholder="描述此知識卡庫的學習主題或用途…"></textarea>
      </div>
      <div class="dialog-actions">
        <button type="submit" value="cancel" formnovalidate class="btn">取消</button>
        <button type="submit" value="save" class="btn btn-primary">儲存卡庫資訊</button>
      </div>
    </form>
  </dialog>

  <!-- 原生 Modal Dialog 2：移動知識卡至其他知識卡庫 -->
  <dialog id="move-card-dialog" aria-labelledby="move-card-dialog-title">
    <h1 id="move-card-dialog-title">移動知識卡至其他知識卡庫</h1>
    <form id="move-card-form" method="dialog" class="editor-form">
      <div class="field-group">
        <label for="move-target-select">選擇目標知識卡庫 (.kcards)</label>
        <select id="move-target-select" class="select" autofocus></select>
      </div>
      <div id="new-target-deck-group" class="field-group" hidden>
        <label for="new-target-deck-name">新知識卡庫名稱 *</label>
        <input type="text" id="new-target-deck-name" class="input" placeholder="例如：數位 IC 時序筆記">
        <p class="hint-text">將在統一存放資料夾自動建立新的 .kcards 檔案並把此知識卡移入。</p>
      </div>
      <div class="dialog-actions">
        <button type="submit" value="cancel" formnovalidate class="btn">取消</button>
        <button type="submit" value="move" class="btn btn-primary">確認移動</button>
      </div>
    </form>
  </dialog>

  <!-- 原生 Modal Dialog 3：刪除確認（預設焦點置於安全的「取消」按鈕） -->
  <dialog id="confirm-delete-dialog" aria-labelledby="confirm-delete-title">
    <h1 id="confirm-delete-title">確認刪除</h1>
    <p id="confirm-delete-desc" class="hint-text"></p>
    <form method="dialog" class="dialog-actions">
      <button type="submit" value="cancel" class="btn" autofocus>取消</button>
      <button type="submit" value="confirm" class="btn btn-danger">確定刪除</button>
    </form>
  </dialog>

  <!-- 原生 Modal Dialog 4：翻卡複習模式（Active Recall Study Mode） -->
  <dialog id="review-dialog" class="review-dialog" aria-labelledby="review-dialog-title">
    <div class="review-top-row">
      <h1 id="review-dialog-title">🎓 知識卡翻卡複習</h1>
      <span id="review-progress-text" class="ext-badge">1 / 1</span>
    </div>
    <div class="review-card-box">
      <h2 id="review-card-title" class="review-question-title"></h2>
      <div id="review-card-tags" class="tag-list"></div>
      <hr>
      <div id="review-answer-placeholder" class="review-placeholder">
        <p>先回想這張知識卡的重點內容，再點擊下方「顯示內文解答」（或按空白鍵）核對。</p>
      </div>
      <div id="review-card-answer" class="markdown-body review-answer-body" hidden></div>
    </div>
    <div class="review-controls">
      <button type="button" id="btn-review-prev" class="btn">← 上一張</button>
      <button type="button" id="btn-review-flip" class="btn btn-primary" autofocus>顯示內文解答 (Space)</button>
      <button type="button" id="btn-review-next" class="btn">下一張 →</button>
      <button type="button" id="btn-review-edit" class="btn">載入編輯</button>
      <form method="dialog">
        <button type="submit" value="close" class="btn">結束複習</button>
      </form>
    </div>
  </dialog>

  <div id="toast-status" class="toast-status" role="status" aria-live="polite" hidden></div>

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
