// @ts-check
'use strict';

const path = require('path');
const vscode = require('vscode');
const {
  parseDeckJson,
  createEmptyDeck,
  updateDeckMeta,
  addCardToDeck,
  updateCardInDeck,
  deleteCardFromDeck,
  transferCardBetweenDecks,
  ensureKcardsFileName,
} = require('./deckModel');
const {
  deckNameFromUri,
  loadAllWorkspaceDecks,
  readDeckRecord,
  writeDeckToDocument,
  writeDeckToUri,
  createDeckFile,
} = require('./workspaceDecks');
const {
  getAiStatus,
  saveAiConfig,
  askWithKnowledgeCards,
} = require('./aiService');
const { buildKnowledgeCardsHtml } = require('./webviewHtml');

const DECK_EDITOR_VIEW_TYPE = 'knowledgeCards.deckEditor';

/**
 * 彙整給前端下拉選單使用的工作區知識卡庫清單與 AI 狀態摘要
 * @param {vscode.ExtensionContext} context
 */
async function collectSharedWebviewContext(context) {
  const [records, ai] = await Promise.all([
    loadAllWorkspaceDecks(),
    getAiStatus(context),
  ]);

  const workspaceDecks = records.map((r) => ({
    uri: r.uri.toString(),
    name: r.deck.library.name,
    relativePath: r.relativePath,
    cardCount: r.deck.cards.length,
  }));

  const aiStatus = {
    provider: ai.provider,
    baseUrl: ai.baseUrl,
    model: ai.model,
    maxRetrievedCards: ai.maxRetrievedCards,
    useLlmRetrieval: ai.useLlmRetrieval,
    hasOpenaiKey: ai.hasOpenaiKey,
    hasGeminiKey: ai.hasGeminiKey,
    vscodeModelCount: ai.vscodeModels.length,
  };

  return { records, workspaceDecks, aiStatus };
}

/**
 * 根據 scopeUri ('__ALL__' 或指定 .kcards URI) 載入待檢索的所有知識卡項目
 * @param {string} scopeUri
 */
async function collectEntriesForScope(scopeUri) {
  const allRecords = await loadAllWorkspaceDecks();
  /** @type {import('./workspaceDecks').WorkspaceDeckRecord[]} */
  let targetRecords = allRecords;

  if (scopeUri && scopeUri !== '__ALL__') {
    const matched = allRecords.filter((r) => r.uri.toString() === scopeUri);
    if (matched.length > 0) {
      targetRecords = matched;
    } else {
      try {
        const single = await readDeckRecord(vscode.Uri.parse(scopeUri));
        targetRecords = [single];
      } catch {
        targetRecords = [];
      }
    }
  }

  /** @type {import('./retriever').IndexedCardEntry[]} */
  const entries = [];
  for (const rec of targetRecords) {
    if (rec.parseError) continue;
    for (const card of rec.deck.cards) {
      entries.push({
        card,
        deckUri: rec.uri.toString(),
        deckName: rec.deck.library.name,
        deckPath: rec.relativePath,
      });
    }
  }
  return entries;
}

/**
 * @implements {vscode.CustomTextEditorProvider}
 */
class DeckEditorProvider {
  /**
   * @param {vscode.ExtensionContext} context
   * @param {{ onTreeChanged: () => void }} callbacks
   */
  constructor(context, callbacks) {
    this.context = context;
    this.onTreeChanged = callbacks.onTreeChanged;
    /** @type {Map<string, Set<vscode.WebviewPanel>>} */
    this.panelsByUri = new Map();
    /** @type {Map<string, string>} */
    this.pendingFocusCardByUri = new Map();
    /** @type {Map<string, 'studio' | 'qa'>} */
    this.pendingTabByUri = new Map();
  }

  dispose() {
    this.panelsByUri.clear();
  }

  /**
   * 開啟指定 .kcards 並自動聚焦到某張知識卡或切換到 AI 問答分頁
   * @param {vscode.Uri} deckUri
   * @param {{ cardId?: string, tab?: 'studio' | 'qa' }} [options]
   */
  async openDeckInEditor(deckUri, options = {}) {
    const key = deckUri.toString();
    if (options.cardId) {
      this.pendingFocusCardByUri.set(key, options.cardId);
    }
    if (options.tab) {
      this.pendingTabByUri.set(key, options.tab);
    }

    await vscode.commands.executeCommand('vscode.openWith', deckUri, DECK_EDITOR_VIEW_TYPE);

    // 若面板早已開啟，立即推送聚焦／切換指令
    const existingPanels = this.panelsByUri.get(key);
    if (existingPanels && existingPanels.size > 0) {
      const cardId = this.pendingFocusCardByUri.get(key);
      const tab = this.pendingTabByUri.get(key);
      this.pendingFocusCardByUri.delete(key);
      this.pendingTabByUri.delete(key);

      for (const panel of existingPanels) {
        if (cardId) {
          panel.webview.postMessage({ type: 'focusCard', cardId });
        }
        if (tab === 'qa') {
          panel.webview.postMessage({ type: 'switchToQa' });
        }
      }
    }
  }

  /**
   * 廣播最新 AI 設定或工作區卡庫清單給所有開啟中的自訂編輯器
   */
  async broadcastSharedRefresh() {
    for (const [uriStr, panels] of this.panelsByUri.entries()) {
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uriStr);
      if (!doc) continue;
      for (const panel of panels) {
        await this.syncDocumentToPanel(doc, panel);
      }
    }
  }

  /**
   * @param {vscode.TextDocument} document
   * @param {vscode.WebviewPanel} panel
   * @param {{ focusCardId?: string, switchToTab?: 'studio' | 'qa', toast?: string }} [extra]
   */
  async syncDocumentToPanel(document, panel, extra = {}) {
    const fallbackName = deckNameFromUri(document.uri);
    const relativePath = vscode.workspace.asRelativePath(document.uri, false);
    let deck;
    /** @type {string | null} */
    let parseError = null;

    try {
      deck = parseDeckJson(document.getText(), fallbackName);
    } catch (err) {
      parseError = err instanceof Error ? err.message : String(err);
      deck = createEmptyDeck({ name: fallbackName });
    }

    const { workspaceDecks, aiStatus } = await collectSharedWebviewContext(this.context);

    await panel.webview.postMessage({
      type: 'syncDeck',
      deckUri: document.uri.toString(),
      relativePath,
      deck,
      parseError,
      workspaceDecks,
      aiStatus,
      focusCardId: extra.focusCardId,
      switchToTab: extra.switchToTab,
      toast: extra.toast,
    });
  }

  /**
   * @param {vscode.TextDocument} document
   * @param {vscode.WebviewPanel} webviewPanel
   */
  async resolveCustomTextEditor(document, webviewPanel) {
    const key = document.uri.toString();
    if (!this.panelsByUri.has(key)) {
      this.panelsByUri.set(key, new Set());
    }
    this.panelsByUri.get(key)?.add(webviewPanel);

    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
    };

    webviewPanel.webview.html = buildKnowledgeCardsHtml({
      webview: webviewPanel.webview,
      extensionUri: this.context.extensionUri,
      viewKind: 'deck',
    });

    /** @type {NodeJS.Timeout | undefined} */
    let docSyncTimer;

    const docChangeSub = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.document.uri.toString() === document.uri.toString()) {
        clearTimeout(docSyncTimer);
        docSyncTimer = setTimeout(() => {
          this.syncDocumentToPanel(document, webviewPanel);
        }, 120);
      }
    });

    const msgSub = webviewPanel.webview.onDidReceiveMessage(async (msg) => {
      await this.handleWebviewMessage(document, webviewPanel, msg);
    });

    webviewPanel.onDidDispose(() => {
      clearTimeout(docSyncTimer);
      docChangeSub.dispose();
      msgSub.dispose();
      const set = this.panelsByUri.get(key);
      if (set) {
        set.delete(webviewPanel);
        if (set.size === 0) {
          this.panelsByUri.delete(key);
        }
      }
    });
  }

  /**
   * @param {vscode.TextDocument} document
   * @param {vscode.WebviewPanel} panel
   * @param {any} msg
   */
  async handleWebviewMessage(document, panel, msg) {
    if (!msg || typeof msg !== 'object') return;
    const key = document.uri.toString();

    try {
      switch (msg.type) {
        case 'ready': {
          const focusCardId = this.pendingFocusCardByUri.get(key);
          const switchToTab = this.pendingTabByUri.get(key);
          this.pendingFocusCardByUri.delete(key);
          this.pendingTabByUri.delete(key);
          await this.syncDocumentToPanel(document, panel, { focusCardId, switchToTab });
          break;
        }

        case 'addCard': {
          const current = parseDeckJson(document.getText(), deckNameFromUri(document.uri));
          const { deck: nextDeck, card } = addCardToDeck(current, msg.card || {});
          await writeDeckToDocument(document, nextDeck);
          this.onTreeChanged();
          await this.syncDocumentToPanel(document, panel, {
            focusCardId: card.id,
            toast: `已新增知識卡《${card.title}》`,
          });
          break;
        }

        case 'updateCard': {
          const current = parseDeckJson(document.getText(), deckNameFromUri(document.uri));
          const { deck: nextDeck, card } = updateCardInDeck(current, msg.cardId, msg.patch || {});
          if (card) {
            await writeDeckToDocument(document, nextDeck);
            this.onTreeChanged();
            await this.syncDocumentToPanel(document, panel, {
              focusCardId: card.id,
              toast: '已儲存知識卡變更',
            });
          }
          break;
        }

        case 'deleteCard': {
          const current = parseDeckJson(document.getText(), deckNameFromUri(document.uri));
          const { deck: nextDeck, removedCard } = deleteCardFromDeck(current, msg.cardId);
          if (removedCard) {
            await writeDeckToDocument(document, nextDeck);
            this.onTreeChanged();
            await this.syncDocumentToPanel(document, panel, {
              toast: `已刪除知識卡《${removedCard.title}》`,
            });
          }
          break;
        }

        case 'updateDeckMeta': {
          const current = parseDeckJson(document.getText(), deckNameFromUri(document.uri));
          const nextDeck = updateDeckMeta(current, msg.meta || {});
          await writeDeckToDocument(document, nextDeck);
          this.onTreeChanged();
          await this.syncDocumentToPanel(document, panel, {
            toast: '已更新知識卡庫資訊',
          });
          break;
        }

        case 'moveCard': {
          const sourceCurrent = parseDeckJson(document.getText(), deckNameFromUri(document.uri));
          /** @type {vscode.Uri | null} */
          let targetUri = null;
          /** @type {import('./deckModel').KnowledgeDeck | null} */
          let targetDeck = null;

          if (typeof msg.createNewDeckName === 'string' && msg.createNewDeckName.trim()) {
            const newName = msg.createNewDeckName.trim();
            const fileName = ensureKcardsFileName(newName);
            const dirUri = vscode.Uri.file(path.dirname(document.uri.fsPath));
            targetUri = vscode.Uri.joinPath(dirUri, fileName);
            targetDeck = createEmptyDeck({ name: newName });
            await createDeckFile(targetUri, targetDeck);
          } else if (typeof msg.targetDeckUri === 'string' && msg.targetDeckUri) {
            targetUri = vscode.Uri.parse(msg.targetDeckUri);
            const rec = await readDeckRecord(targetUri);
            if (rec.parseError) {
              throw new Error(`目標知識卡庫 JSON 格式錯誤，無法移入：${rec.parseError}`);
            }
            targetDeck = rec.deck;
          }

          if (!targetUri || !targetDeck) return;

          const moved = transferCardBetweenDecks(sourceCurrent, targetDeck, msg.cardId);
          if (!moved.movedCard) return;

          await writeDeckToDocument(document, moved.sourceDeck);
          await writeDeckToUri(targetUri, moved.targetDeck);
          this.onTreeChanged();
          await this.broadcastSharedRefresh();
          await this.syncDocumentToPanel(document, panel, {
            toast: `已將《${moved.movedCard.title}》移至「${moved.targetDeck.library.name}」`,
          });
          break;
        }

        case 'requestMoveDeck': {
          await vscode.commands.executeCommand('knowledgeCards.moveDeck', document.uri);
          break;
        }

        case 'requestDeleteDeck': {
          await vscode.commands.executeCommand('knowledgeCards.deleteDeck', document.uri, { skipConfirm: true });
          break;
        }

        case 'openRawJson': {
          await vscode.commands.executeCommand('vscode.openWith', document.uri, 'default');
          break;
        }

        case 'openReferencedCard': {
          if (msg.deckUri && msg.cardId) {
            await this.openDeckInEditor(vscode.Uri.parse(msg.deckUri), {
              cardId: msg.cardId,
              tab: 'studio',
            });
          }
          break;
        }

        case 'saveAiSettings': {
          await saveAiConfig(this.context, msg.settings || {});
          await this.broadcastSharedRefresh();
          panel.webview.postMessage({ type: 'toast', message: '已儲存 AI 模型設定' });
          break;
        }

        case 'askAi': {
          const entries = await collectEntriesForScope(msg.scopeUri || document.uri.toString());
          const result = await askWithKnowledgeCards(this.context, {
            question: msg.question || '',
            entries,
            history: Array.isArray(msg.history) ? msg.history : [],
            onProgress: (p) => {
              panel.webview.postMessage({ type: 'qaProgress', message: p.message });
            },
          });
          panel.webview.postMessage({ type: 'qaResult', result });
          break;
        }
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      if (msg.type === 'askAi') {
        panel.webview.postMessage({ type: 'qaError', error: errMsg });
      } else {
        vscode.window.showErrorMessage(`知識卡庫操作失敗：${errMsg}`);
      }
    }
  }
}

module.exports = {
  DECK_EDITOR_VIEW_TYPE,
  DeckEditorProvider,
  collectSharedWebviewContext,
  collectEntriesForScope,
};
