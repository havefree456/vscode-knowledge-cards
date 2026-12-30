// @ts-check
'use strict';

const crypto = require('crypto');
const vscode = require('vscode');

/**
 * 產生符合嚴格 CSP 與 Modern Web Guidance 語意規範的 Webview HTML
 * @param {{
 *   webview: vscode.Webview,
 *   extensionUri: vscode.Uri,
 *   viewKind: 'deck' | 'standalone-qa'
 * }} params
 * @returns {string}
 */
function buildKnowledgeCardsHtml(params) {
  const { webview, extensionUri, viewKind } = params;
  const nonce = crypto.randomBytes(16).toString('base64');

  const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'webview.css'));
  const mdScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'markdownDom.js'));
  const appScriptUri = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, 'media', 'webview.js'));

  const isStandaloneQa = viewKind === 'standalone-qa';

  return `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">
  <title>知識卡庫</title>
  <link rel="stylesheet" href="${cssUri}">
</head>
<body data-view-kind="${viewKind}">
  <div class="app-shell">
    <header class="top-header">
      <div class="deck-heading-group">
        <div class="title-row">
          <h1 id="header-title">${isStandaloneQa ? 'AI 知識卡檢索與問答中心' : '知識卡庫'}</h1>
          <span id="header-ext-badge" class="ext-badge">${isStandaloneQa ? 'RAG 檢索問答' : '.kcards'}</span>
        </div>
        <div id="header-subtitle" class="deck-subtitle"></div>
      </div>

      <div class="header-controls">
        <div id="mode-tabs-wrap" class="mode-tabs" role="group" aria-label="檢視模式切換" ${isStandaloneQa ? 'hidden' : ''}>
          <button type="button" id="tab-studio-btn" class="tab-btn" aria-pressed="${!isStandaloneQa}">🗂 知識卡管理</button>
          <button type="button" id="tab-qa-btn" class="tab-btn" aria-pressed="${isStandaloneQa}">✨ AI 檢索問答</button>
        </div>

        <div id="deck-header-actions" class="header-controls" ${isStandaloneQa ? 'hidden' : ''}>
          <button type="button" id="btn-new-card" class="btn btn-primary">＋ 新增知識卡</button>
          <button type="button" id="btn-edit-deck" class="btn">✎ 卡庫資訊</button>
          <button type="button" id="btn-move-deck" class="btn">⇄ 移動卡庫</button>
          <button type="button" id="btn-open-json" class="btn">{ } JSON</button>
          <button type="button" id="btn-delete-deck" class="btn btn-danger">刪除此卡庫</button>
        </div>
      </div>
    </header>

    <div id="error-banner" class="error-banner" role="alert" hidden>
      <span id="error-banner-text"></span>
      <button type="button" id="btn-fix-json" class="btn">開啟 JSON 純文字修復</button>
    </div>

    <main class="main-content">
      <!-- 知識卡管理工作區 -->
      <section id="studio-view" class="studio-view" aria-label="知識卡瀏覽與編輯" ${isStandaloneQa ? 'hidden' : ''}>
        <aside class="cards-sidebar" aria-label="知識卡清單與篩選">
          <search class="search-panel">
            <div class="search-row">
              <label for="card-search-input" class="visually-hidden">搜尋知識卡標題、內文或標籤</label>
              <input
                type="search"
                id="card-search-input"
                class="input"
                placeholder="搜尋標題、內文、標籤…"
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

          <ul id="card-list" class="card-list" aria-label="知識卡項目"></ul>
        </aside>

        <section class="card-editor-pane" aria-label="知識卡詳細內容編輯">
          <div id="empty-card-state" class="empty-state">
            <h2>開始建立您的學習知識卡</h2>
            <p>每一張知識卡都會記錄標題、Markdown 筆記內文、標籤、建立時間與上次修改時間，並支援隨時跨卡庫移動與 AI 大模型檢索問答。</p>
            <button type="button" id="btn-empty-add-card" class="btn btn-primary">＋ 新增第一張知識卡</button>
          </div>

          <div id="card-detail-wrap" hidden>
            <div class="editor-toolbar">
              <div class="timestamps-bar">
                <span id="card-created-at">建立時間：—</span>
                <span id="card-updated-at">上次修改：—</span>
                <span id="dirty-badge" class="dirty-indicator" hidden>● 尚未儲存修改</span>
              </div>
              <div class="header-controls">
                <button type="submit" form="card-edit-form" id="btn-save-card" class="btn btn-primary">儲存修改 (Ctrl+S)</button>
                <button type="button" id="btn-move-card" class="btn">⇄ 移至其他卡庫</button>
                <button type="button" id="btn-delete-card" class="btn btn-danger">刪除卡片</button>
              </div>
            </div>

            <form id="card-edit-form" class="editor-form">
              <div class="field-group">
                <label for="edit-card-title">知識卡標題 *</label>
                <input type="text" id="edit-card-title" name="title" class="input" required maxlength="200">
              </div>

              <div class="meta-grid">
                <div class="field-group">
                  <label for="edit-card-tags">分類標籤（以逗號分隔）</label>
                  <input type="text" id="edit-card-tags" name="tags" class="input" placeholder="例如：JavaScript, 非同步, 演算法">
                </div>
                <div class="field-group">
                  <label for="edit-card-source">學習來源／檔案參考</label>
                  <input type="text" id="edit-card-source" name="source" class="input" placeholder="例如：src/index.js:15-40 或章節名稱">
                </div>
                <div class="checkbox-row">
                  <input type="checkbox" id="edit-card-pinned" name="pinned">
                  <label for="edit-card-pinned">★ 置頂重點</label>
                </div>
              </div>

              <div class="field-group">
                <div class="content-header-row">
                  <label for="edit-card-content">知識卡內文（支援 Markdown 語法與程式碼區塊）</label>
                  <div class="mode-tabs" role="group" aria-label="內文編輯預覽版面">
                    <button type="button" id="layout-edit-btn" class="tab-btn btn-sm" aria-pressed="false">純編輯</button>
                    <button type="button" id="layout-split-btn" class="tab-btn btn-sm" aria-pressed="true">並排預覽</button>
                    <button type="button" id="layout-preview-btn" class="tab-btn btn-sm" aria-pressed="false">純預覽</button>
                  </div>
                </div>

                <div id="content-workspace" class="content-workspace" data-layout="split">
                  <textarea
                    id="edit-card-content"
                    name="content"
                    class="textarea content-textarea"
                    placeholder="在此輸入學習筆記重點、概念整理或程式碼範例…"
                  ></textarea>
                  <div id="card-markdown-preview" class="markdown-preview markdown-body" aria-label="Markdown 渲染預覽"></div>
                </div>
              </div>
            </form>
          </div>
        </section>
      </section>

      <!-- AI 知識卡檢索問答工作區 -->
      <section id="qa-view" class="qa-view" aria-label="AI 知識卡檢索與問答" ${isStandaloneQa ? '' : 'hidden'}>
        <div class="qa-toolbar">
          <div class="qa-scope-group">
            <label for="qa-scope-select">檢索範圍：</label>
            <select id="qa-scope-select" class="select qa-scope-select"></select>
            <span id="qa-provider-pill" class="qa-status-pill">模型：自動偵測</span>
          </div>
          <div class="header-controls">
            <button type="button" id="btn-clear-qa" class="btn btn-sm">清空對話</button>
            <button type="button" id="btn-open-ai-settings" class="btn btn-sm">⚙ AI 模型設定</button>
          </div>
        </div>

        <div id="qa-messages" class="qa-messages">
          <div id="qa-welcome" class="qa-welcome">
            <h2>✨ 透過 AI 大模型檢索您的知識卡並回答問題</h2>
            <p>系統會先從選定的知識卡庫中進行「中英程式碼混合檢索 + AI 語意篩選」，挑出最相關的知識卡作為依據來回答問題，並附上可點擊跳轉的來源卡片。</p>
            <div class="qa-suggestions">
              <button type="button" class="btn btn-sm" data-sample-question="幫我整理目前知識卡庫裡所有的重點主題有哪些？">整理卡庫內所有重點主題</button>
              <button type="button" class="btn btn-sm" data-sample-question="git restore 跟 git revert 有什麼差別？什麼時候該用哪一個？">git restore 與 revert 差異</button>
              <button type="button" class="btn btn-sm" data-sample-question="JavaScript 的 Microtask 與 Macrotask 執行順序是什麼？">Microtask 與 Macrotask 順序</button>
            </div>
          </div>
        </div>

        <form id="qa-form" class="qa-composer" aria-label="向知識卡庫提問">
          <div class="qa-input-wrap">
            <label for="qa-input" class="visually-hidden">輸入問題向知識卡庫提問</label>
            <textarea
              id="qa-input"
              name="question"
              class="textarea qa-textarea"
              placeholder="輸入想查詢的學習問題（按 Enter 送出提問，Shift+Enter 換行，支援中文輸入法選字）…"
              rows="2"
            ></textarea>
          </div>
          <button type="submit" id="btn-send-qa" class="btn btn-primary">檢索並提問</button>
        </form>
      </section>
    </main>
  </div>

  <!-- 原生 Modal Dialog 1：新增知識卡 -->
  <dialog id="add-card-dialog" aria-labelledby="add-card-dialog-title">
    <h1 id="add-card-dialog-title">新增知識卡</h1>
    <form id="add-card-form" method="dialog" class="editor-form">
      <div class="field-group">
        <label for="new-card-title">知識卡標題 *</label>
        <input type="text" id="new-card-title" name="title" class="input" required autofocus maxlength="200" placeholder="例如：React useEffect 清理函式時機">
      </div>
      <div class="field-group">
        <label for="new-card-tags">分類標籤（以逗號分隔）</label>
        <input type="text" id="new-card-tags" name="tags" class="input" placeholder="例如：React, Hooks, 前端">
      </div>
      <div class="field-group">
        <label for="new-card-source">學習來源／參考出處</label>
        <input type="text" id="new-card-source" name="source" class="input" placeholder="選填，例如檔案路徑或教材章節">
      </div>
      <div class="checkbox-row">
        <input type="checkbox" id="new-card-pinned" name="pinned">
        <label for="new-card-pinned">★ 標記為置頂重點</label>
      </div>
      <div class="field-group">
        <label for="new-card-content">知識卡內文（支援 Markdown）</label>
        <textarea id="new-card-content" name="content" class="textarea" rows="6" placeholder="輸入學習到的筆記內容…"></textarea>
      </div>
      <div class="dialog-actions">
        <button type="submit" value="cancel" formnovalidate class="btn">取消</button>
        <button type="submit" value="create" class="btn btn-primary">建立知識卡</button>
      </div>
    </form>
  </dialog>

  <!-- 原生 Modal Dialog 2：編輯知識卡庫資訊 -->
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

  <!-- 原生 Modal Dialog 3：移動知識卡至其他知識卡庫 -->
  <dialog id="move-card-dialog" aria-labelledby="move-card-dialog-title">
    <h1 id="move-card-dialog-title">移動知識卡至其他知識卡庫</h1>
    <form id="move-card-form" method="dialog" class="editor-form">
      <div class="field-group">
        <label for="move-target-select">選擇目標知識卡庫 (.kcards)</label>
        <select id="move-target-select" class="select" autofocus></select>
      </div>
      <div id="new-target-deck-group" class="field-group" hidden>
        <label for="new-target-deck-name">新知識卡庫名稱 *</label>
        <input type="text" id="new-target-deck-name" class="input" placeholder="例如：進階演算法筆記">
        <p class="hint-text">將在目前資料夾自動建立新的 .kcards 檔案並把此知識卡移入。</p>
      </div>
      <div class="dialog-actions">
        <button type="submit" value="cancel" formnovalidate class="btn">取消</button>
        <button type="submit" value="move" class="btn btn-primary">確認移動</button>
      </div>
    </form>
  </dialog>

  <!-- 原生 Modal Dialog 4：刪除確認（預設焦點置於安全的「取消」按鈕） -->
  <dialog id="confirm-delete-dialog" aria-labelledby="confirm-delete-title">
    <h1 id="confirm-delete-title">確認刪除</h1>
    <p id="confirm-delete-desc" class="hint-text"></p>
    <form method="dialog" class="dialog-actions">
      <button type="submit" value="cancel" class="btn" autofocus>取消</button>
      <button type="submit" value="confirm" class="btn btn-danger">確定刪除</button>
    </form>
  </dialog>

  <!-- 原生 Modal Dialog 5：AI 大模型設定 -->
  <dialog id="ai-settings-dialog" aria-labelledby="ai-settings-title">
    <h1 id="ai-settings-title">AI 大模型與檢索設定</h1>
    <form id="ai-settings-form" method="dialog" class="editor-form">
      <div class="field-group">
        <label for="ai-provider-select">AI 模型提供者</label>
        <select id="ai-provider-select" class="select" autofocus>
          <option value="auto">自動選擇 (優先已設定金鑰 / 本機模型 / VS Code 內建模型)</option>
          <option value="vscode-lm">VS Code 內建語言模型 (vscode.lm，如 Copilot)</option>
          <option value="openai-compatible">OpenAI 相容 API (OpenAI / Ollama / LM Studio / DeepSeek)</option>
          <option value="gemini">Google Gemini API (generativelanguage.googleapis.com)</option>
        </select>
      </div>

      <div class="field-group">
        <label for="ai-baseurl-input">OpenAI 相容 Base URL（本機 Ollama 可填 http://127.0.0.1:11434/v1）</label>
        <input type="url" id="ai-baseurl-input" class="input" autocorrect="off" autocapitalize="none" spellcheck="false">
      </div>

      <div class="field-group">
        <label for="ai-model-input">指定模型名稱（留空自動使用預設值，如 gpt-4o-mini / gemini-2.5-flash）</label>
        <input type="text" id="ai-model-input" class="input" autocorrect="off" autocapitalize="none" spellcheck="false" placeholder="例如：gpt-4o-mini、qwen2.5:7b、gemini-2.5-flash">
      </div>

      <div class="field-group">
        <label for="ai-max-cards-input">單次問答最多引用幾張知識卡 (1–20)</label>
        <input type="number" id="ai-max-cards-input" class="input" min="1" max="20" value="6">
      </div>

      <div class="checkbox-row">
        <input type="checkbox" id="ai-use-llm-check" checked>
        <label for="ai-use-llm-check">啟用 AI 大模型兩階段語意檢索（先由大模型篩選相關卡片，再生成回答）</label>
      </div>

      <div class="field-group">
        <label for="ai-openai-key-input">OpenAI 相容 API Key（加密存入 VS Code SecretStorage，留空不變）</label>
        <input type="password" id="ai-openai-key-input" class="input" autocomplete="new-password" placeholder="輸入新金鑰，或輸入 CLEAR 清除已存金鑰">
      </div>

      <div class="field-group">
        <label for="ai-gemini-key-input">Google Gemini API Key（加密存入 VS Code SecretStorage，留空不變）</label>
        <input type="password" id="ai-gemini-key-input" class="input" autocomplete="new-password" placeholder="輸入新金鑰，或輸入 CLEAR 清除已存金鑰">
      </div>

      <p id="ai-key-status-hint" class="hint-text"></p>

      <div class="dialog-actions">
        <button type="submit" value="cancel" formnovalidate class="btn">取消</button>
        <button type="submit" value="save" class="btn btn-primary">儲存 AI 設定</button>
      </div>
    </form>
  </dialog>

  <div id="toast-status" class="toast-status" role="status" aria-live="polite" hidden></div>

  <script nonce="${nonce}" src="${mdScriptUri}"></script>
  <script nonce="${nonce}" src="${appScriptUri}"></script>
</body>
</html>`;
}

module.exports = {
  buildKnowledgeCardsHtml,
};
