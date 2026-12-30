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
  getUiLanguage,
  deckNameFromUri,
  resolveStorageFolder,
  ensureStorageFolderExists,
  describeDeckPath,
  loadAllWorkspaceDecks,
  readDeckRecord,
  writeDeckToDocument,
  writeDeckToUri,
  createDeckFile,
} = require('./workspaceDecks');
const { buildKnowledgeCardsHtml } = require('./webviewHtml');
const { normalizeLang, t } = require('../media/i18n');

const DECK_EDITOR_VIEW_TYPE = 'knowledgeCards.deckEditor';

/**
 * @param {string} rawSource
 * @param {vscode.Uri} deckUri
 */
async function openSourceReference(rawSource, deckUri) {
  const trimmed = (rawSource || '').trim();
  if (!trimmed) return;

  const lineMatch = trimmed.match(/^(.*?)(?::(\d+)(?:-(\d+))?)?$/);
  const filePart = (lineMatch?.[1] || trimmed).trim();
  const startLine = lineMatch?.[2] ? Math.max(1, Number(lineMatch[2])) : 1;
  const endLine = lineMatch?.[3] ? Math.max(startLine, Number(lineMatch[3])) : startLine;

  /** @type {vscode.Uri[]} */
  const candidates = [];
  if (path.isAbsolute(filePart)) {
    candidates.push(vscode.Uri.file(filePart));
  } else {
    const cleanRel = filePart.replace(/\\/g, '/').replace(/^\.\//, '');
    for (const folder of vscode.workspace.workspaceFolders || []) {
      candidates.push(vscode.Uri.joinPath(folder.uri, ...cleanRel.split('/').filter(Boolean)));
    }
    candidates.push(vscode.Uri.file(path.resolve(path.dirname(deckUri.fsPath), filePart)));
  }

  for (const uri of candidates) {
    try {
      await vscode.workspace.fs.stat(uri);
      const doc = await vscode.workspace.openTextDocument(uri);
      const range = new vscode.Range(
        new vscode.Position(Math.min(startLine - 1, Math.max(0, doc.lineCount - 1)), 0),
        new vscode.Position(Math.min(endLine - 1, Math.max(0, doc.lineCount - 1)), 0),
      );
      await vscode.window.showTextDocument(doc, {
        viewColumn: vscode.ViewColumn.Beside,
        selection: range,
        preview: true,
      });
      return;
    } catch {
      // Try next candidate
    }
  }

  vscode.window.showWarningMessage(t(getUiLanguage(), 'sourceNotFoundWarn', filePart));
}

/**
 * @implements {vscode.CustomTextEditorProvider}
 */
class DeckEditorProvider {
  /**
   * @param {vscode.ExtensionContext} context
   * @param {import('./imeHostService').ImeHostService} imeService
   * @param {{ onTreeChanged: () => void }} callbacks
   */
  constructor(context, imeService, callbacks) {
    this.context = context;
    this.imeService = imeService;
    this.onTreeChanged = callbacks.onTreeChanged;
    /** @type {Map<string, Set<vscode.WebviewPanel>>} */
    this.panelsByUri = new Map();
    /** @type {Map<string, string>} */
    this.pendingFocusCardByUri = new Map();
    /** @type {Set<string>} */
    this.pendingCreateModeByUri = new Set();
  }

  dispose() {
    this.panelsByUri.clear();
  }

  /**
   * @param {vscode.Uri} deckUri
   * @param {{ cardId?: string, createMode?: boolean }} [options]
   */
  async openDeckInEditor(deckUri, options = {}) {
    const key = deckUri.toString();
    if (options.cardId) {
      this.pendingFocusCardByUri.set(key, options.cardId);
    }
    if (options.createMode) {
      this.pendingCreateModeByUri.add(key);
    }

    await vscode.commands.executeCommand('vscode.openWith', deckUri, DECK_EDITOR_VIEW_TYPE);

    const existingPanels = this.panelsByUri.get(key);
    if (existingPanels && existingPanels.size > 0) {
      const cardId = this.pendingFocusCardByUri.get(key);
      const createMode = this.pendingCreateModeByUri.has(key);
      this.pendingFocusCardByUri.delete(key);
      this.pendingCreateModeByUri.delete(key);

      for (const panel of existingPanels) {
        if (createMode) {
          panel.webview.postMessage({ type: 'enterCreateMode' });
        } else if (cardId) {
          panel.webview.postMessage({ type: 'focusCard', cardId });
        }
      }
    }
  }

  async broadcastSharedRefresh() {
    for (const [uriStr, panels] of this.panelsByUri.entries()) {
      const doc = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uriStr);
      if (!doc) continue;
      for (const panel of panels) {
        await this.syncDocumentToPanel(doc, panel);
      }
    }
  }

  broadcastImeConfig() {
    const imeBootstrap = this.imeService.getWebviewBootstrapPayload();
    for (const panels of this.panelsByUri.values()) {
      for (const panel of panels) {
        panel.webview.postMessage({ type: 'imeConfigChanged', imeBootstrap });
      }
    }
  }

  broadcastLanguage() {
    const language = getUiLanguage();
    for (const panels of this.panelsByUri.values()) {
      for (const panel of panels) {
        panel.webview.postMessage({ type: 'uiLanguageChanged', language });
      }
    }
  }

  /**
   * @param {vscode.TextDocument} document
   * @param {vscode.WebviewPanel} panel
   * @param {{ focusCardId?: string, startCreateMode?: boolean, toast?: string }} [extra]
   */
  async syncDocumentToPanel(document, panel, extra = {}) {
    const fallbackName = deckNameFromUri(document.uri);
    const { relativePath } = describeDeckPath(document.uri);
    const storage = resolveStorageFolder();
    const cfg = vscode.workspace.getConfiguration('knowledgeCards');
    const autoNormalizePastedTables = cfg.get('autoNormalizePastedTables', true);
    const uiLanguage = getUiLanguage();

    let deck;
    /** @type {string | null} */
    let parseError = null;

    try {
      deck = parseDeckJson(document.getText(), fallbackName);
    } catch (err) {
      parseError = err instanceof Error ? err.message : String(err);
      deck = createEmptyDeck({ name: fallbackName });
    }

    const records = await loadAllWorkspaceDecks();
    const workspaceDecks = records.map((r) => ({
      uri: r.uri.toString(),
      name: r.deck.library.name,
      relativePath: r.relativePath,
      cardCount: r.deck.cards.length,
    }));

    const imeBootstrap = this.imeService.getWebviewBootstrapPayload();

    await panel.webview.postMessage({
      type: 'syncDeck',
      uiLanguage,
      deckUri: document.uri.toString(),
      relativePath,
      storageDisplayPath: storage.displayPath,
      autoNormalizePastedTables,
      deck,
      parseError,
      workspaceDecks,
      imeBootstrap,
      focusCardId: extra.focusCardId,
      startCreateMode: extra.startCreateMode,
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
      initialLang: getUiLanguage(),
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
    const lang = getUiLanguage();

    try {
      switch (msg.type) {
        case 'ready': {
          const focusCardId = this.pendingFocusCardByUri.get(key);
          const startCreateMode = this.pendingCreateModeByUri.has(key);
          this.pendingFocusCardByUri.delete(key);
          this.pendingCreateModeByUri.delete(key);
          await this.syncDocumentToPanel(document, panel, { focusCardId, startCreateMode });
          break;
        }

        case 'setUiLanguage': {
          const nextLang = normalizeLang(msg.language);
          await vscode.workspace
            .getConfiguration('knowledgeCards')
            .update('language', nextLang, vscode.ConfigurationTarget.Global);
          this.onTreeChanged();
          this.broadcastLanguage();
          break;
        }

        case 'imeLoadDict': {
          try {
            const { files, user } = await this.imeService.loadSchemeFiles(msg.scheme, msg.have);
            panel.webview.postMessage({
              type: 'imeDictLoaded',
              reqId: msg.reqId,
              files,
              user,
            });
          } catch (err) {
            panel.webview.postMessage({
              type: 'imeDictLoaded',
              reqId: msg.reqId,
              error: err instanceof Error ? err.message : String(err),
            });
          }
          break;
        }

        case 'imeSetEnabled': {
          await this.imeService.setEnabled(Boolean(msg.enabled));
          this.broadcastImeConfig();
          break;
        }

        case 'imeSaveState': {
          await this.imeService.saveState(msg.state);
          this.broadcastImeConfig();
          break;
        }

        case 'imeLearn': {
          await this.imeService.learnWord(msg.key, msg.text);
          break;
        }

        case 'addCard': {
          const current = parseDeckJson(document.getText(), deckNameFromUri(document.uri));
          const { deck: nextDeck, card } = addCardToDeck(current, msg.card || {});
          await writeDeckToDocument(document, nextDeck);
          this.onTreeChanged();
          await this.syncDocumentToPanel(document, panel, {
            startCreateMode: true,
            toast: t(getUiLanguage(), 'cardAddedToast', card.title),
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
              toast: t(getUiLanguage(), 'cardSavedToast'),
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
              toast: t(getUiLanguage(), 'cardDeletedToast', removedCard.title),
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
            toast: t(getUiLanguage(), 'deckMetaSavedToast'),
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
            const storageUri = await ensureStorageFolderExists();
            targetUri = vscode.Uri.joinPath(storageUri, fileName);
            targetDeck = createEmptyDeck({ name: newName });
            await createDeckFile(targetUri, targetDeck);
          } else if (typeof msg.targetDeckUri === 'string' && msg.targetDeckUri) {
            targetUri = vscode.Uri.parse(msg.targetDeckUri);
            const rec = await readDeckRecord(targetUri);
            if (rec.parseError) {
              throw new Error(rec.parseError);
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
            toast: t(getUiLanguage(), 'cardMovedToast', moved.movedCard.title, moved.targetDeck.library.name),
          });
          break;
        }

        case 'openSourceLocation': {
          await openSourceReference(msg.source || '', document.uri);
          break;
        }

        case 'requestSelectStorageFolder': {
          await vscode.commands.executeCommand('knowledgeCards.selectStorageFolder');
          break;
        }

        case 'requestCopyDeckPath': {
          await vscode.commands.executeCommand('knowledgeCards.copyDeckPath', document.uri);
          panel.webview.postMessage({ type: 'toast', message: t(getUiLanguage(), 'pathCopiedToast') });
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
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      vscode.window.showErrorMessage(`${t(lang, 'appTitle')}: ${errMsg}`);
    }
  }
}

module.exports = {
  DECK_EDITOR_VIEW_TYPE,
  DeckEditorProvider,
  openSourceReference,
};
