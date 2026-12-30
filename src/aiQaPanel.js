// @ts-check
'use strict';

const vscode = require('vscode');
const { saveAiConfig, askWithKnowledgeCards } = require('./aiService');
const { buildKnowledgeCardsHtml } = require('./webviewHtml');
const {
  collectSharedWebviewContext,
  collectEntriesForScope,
} = require('./deckEditorProvider');

class AiQaPanelManager {
  /**
   * @param {vscode.ExtensionContext} context
   * @param {{ openCardInDeck: (uri: vscode.Uri, cardId: string) => Promise<void>, onAiConfigSaved: () => Promise<void> }} hooks
   */
  constructor(context, hooks) {
    this.context = context;
    this.hooks = hooks;
    /** @type {vscode.WebviewPanel | null} */
    this.panel = null;
    /** @type {string | undefined} */
    this.pendingPreferredScope = undefined;
  }

  dispose() {
    if (this.panel) {
      this.panel.dispose();
      this.panel = null;
    }
  }

  /**
   * 開啟或聚焦獨立的「AI 知識卡檢索與問答中心」面板
   * @param {vscode.Uri} [preferredDeckUri]
   */
  async open(preferredDeckUri) {
    const scopeStr = preferredDeckUri ? preferredDeckUri.toString() : '__ALL__';

    if (this.panel) {
      this.panel.reveal(vscode.ViewColumn.Active);
      await this.syncState(scopeStr);
      return;
    }

    this.pendingPreferredScope = scopeStr;
    const panel = vscode.window.createWebviewPanel(
      'knowledgeCards.aiQaCenter',
      'AI 知識卡檢索與問答',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'media')],
      },
    );

    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'activity-icon.svg');
    panel.webview.html = buildKnowledgeCardsHtml({
      webview: panel.webview,
      extensionUri: this.context.extensionUri,
      viewKind: 'standalone-qa',
    });

    const msgSub = panel.webview.onDidReceiveMessage(async (msg) => {
      await this.handleMessage(panel, msg);
    });

    panel.onDidDispose(() => {
      msgSub.dispose();
      if (this.panel === panel) {
        this.panel = null;
      }
    });
  }

  /**
   * @param {string} [preferredScopeUri]
   * @param {string} [toast]
   */
  async syncState(preferredScopeUri, toast) {
    if (!this.panel) return;
    const { workspaceDecks, aiStatus } = await collectSharedWebviewContext(this.context);
    await this.panel.webview.postMessage({
      type: 'syncStandaloneQa',
      workspaceDecks,
      aiStatus,
      preferredScopeUri,
      toast,
    });
  }

  /**
   * @param {vscode.WebviewPanel} panel
   * @param {any} msg
   */
  async handleMessage(panel, msg) {
    if (!msg || typeof msg !== 'object') return;

    try {
      switch (msg.type) {
        case 'ready': {
          const preferred = this.pendingPreferredScope;
          this.pendingPreferredScope = undefined;
          await this.syncState(preferred);
          break;
        }

        case 'saveAiSettings': {
          await saveAiConfig(this.context, msg.settings || {});
          await this.syncState(undefined, '已儲存 AI 模型設定');
          await this.hooks.onAiConfigSaved();
          break;
        }

        case 'openReferencedCard': {
          if (msg.deckUri && msg.cardId) {
            await this.hooks.openCardInDeck(vscode.Uri.parse(msg.deckUri), msg.cardId);
          }
          break;
        }

        case 'askAi': {
          const entries = await collectEntriesForScope(msg.scopeUri || '__ALL__');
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
        vscode.window.showErrorMessage(`AI 問答面板錯誤：${errMsg}`);
      }
    }
  }
}

module.exports = {
  AiQaPanelManager,
};
