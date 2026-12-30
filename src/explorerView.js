// @ts-check
'use strict';

const vscode = require('vscode');
const { KCARDS_EXT } = require('./deckModel');
const {
  resolveStorageFolder,
  loadAllWorkspaceDecks,
  readDeckRecord,
} = require('./workspaceDecks');

/** @typedef {import('./deckModel').KnowledgeCard} KnowledgeCard */
/** @typedef {import('./workspaceDecks').WorkspaceDeckRecord} WorkspaceDeckRecord */

/**
 * @param {string} iso
 * @returns {string}
 */
function formatLocalTime(iso) {
  if (!iso) return '未知';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-TW', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

class DeckTreeItem extends vscode.TreeItem {
  /**
   * @param {WorkspaceDeckRecord} record
   */
  constructor(record) {
    super(
      record.deck.library.name,
      record.deck.cards.length > 0
        ? vscode.TreeItemCollapsibleState.Collapsed
        : vscode.TreeItemCollapsibleState.None,
    );
    this.record = record;
    this.uri = record.uri;
    this.contextValue = 'deck';
    this.resourceUri = record.uri;

    const locLabel = record.inManagedFolder
      ? record.relativePath
      : `[外部] ${record.relativePath}`;

    if (record.parseError) {
      this.description = `JSON 格式錯誤 · ${locLabel}`;
      this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
    } else {
      this.description = `${record.deck.cards.length} 張卡 · ${locLabel}`;
      this.iconPath = new vscode.ThemeIcon('book');
    }

    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = false;
    md.appendMarkdown(`**${record.deck.library.name}**\n\n`);
    if (record.deck.library.description) {
      md.appendMarkdown(`${record.deck.library.description}\n\n`);
    }
    if (record.parseError) {
      md.appendMarkdown(`⚠️ ${record.parseError}\n\n`);
    }
    md.appendMarkdown(`- **檔案路徑**：\`${record.uri.fsPath}\`\n`);
    md.appendMarkdown(`- **知識卡數量**：${record.deck.cards.length} 張\n`);
    md.appendMarkdown(`- **建立時間**：${formatLocalTime(record.deck.library.createdAt)}\n`);
    md.appendMarkdown(`- **上次修改**：${formatLocalTime(record.deck.library.updatedAt)}\n`);
    this.tooltip = md;

    this.command = {
      command: 'knowledgeCards.openDeck',
      title: '開啟知識卡庫',
      arguments: [record.uri],
    };
  }
}

class CardTreeItem extends vscode.TreeItem {
  /**
   * @param {vscode.Uri} deckUri
   * @param {string} deckName
   * @param {KnowledgeCard} card
   */
  constructor(deckUri, deckName, card) {
    const label = card.pinned ? `★ ${card.title}` : card.title;
    super(label, vscode.TreeItemCollapsibleState.None);
    this.deckUri = deckUri;
    this.deckName = deckName;
    this.card = card;
    this.contextValue = 'card';
    this.iconPath = new vscode.ThemeIcon(card.pinned ? 'pinned' : 'note');

    const tagSummary = card.tags.length > 0
      ? card.tags.slice(0, 3).map((t) => `#${t}`).join(' ')
      : '';
    this.description = tagSummary || formatLocalTime(card.updatedAt).slice(0, 10);

    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = false;
    md.appendMarkdown(`### ${card.title}\n\n`);
    md.appendMarkdown(`- **所屬卡庫**：${deckName}\n`);
    md.appendMarkdown(`- **建立時間**：${formatLocalTime(card.createdAt)}\n`);
    md.appendMarkdown(`- **上次修改**：${formatLocalTime(card.updatedAt)}\n`);
    if (card.tags.length > 0) {
      md.appendMarkdown(`- **標籤**：${card.tags.map((t) => `\`#${t}\``).join(' ')}\n`);
    }
    if (card.source) {
      md.appendMarkdown(`- **來源**：\`${card.source}\`\n`);
    }
    if (card.content.trim()) {
      const preview = card.content.trim().slice(0, 240);
      md.appendMarkdown(`\n---\n\n${preview}${card.content.trim().length > 240 ? '…' : ''}`);
    }
    this.tooltip = md;

    this.command = {
      command: 'knowledgeCards.openCard',
      title: '開啟並編輯知識卡',
      arguments: [{ deckUri, cardId: card.id }],
    };
  }
}

/**
 * @implements {vscode.TreeDataProvider<DeckTreeItem | CardTreeItem>}
 */
class KnowledgeCardsTreeProvider {
  constructor() {
    /** @type {vscode.EventEmitter<DeckTreeItem | CardTreeItem | undefined | void>} */
    this._onDidChangeTreeData = new vscode.EventEmitter();
    this.onDidChangeTreeData = this._onDidChangeTreeData.event;
    /** @type {NodeJS.Timeout | undefined} */
    this._refreshTimer = undefined;
    /** @type {vscode.TreeView<DeckTreeItem | CardTreeItem> | null} */
    this._treeView = null;

    const watcher = vscode.workspace.createFileSystemWatcher(`**/*${KCARDS_EXT}`);
    const triggerRefresh = () => this.scheduleRefresh();

    this._disposables = [
      this._onDidChangeTreeData,
      watcher,
      watcher.onDidCreate(triggerRefresh),
      watcher.onDidChange(triggerRefresh),
      watcher.onDidDelete(triggerRefresh),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.path.toLowerCase().endsWith(KCARDS_EXT)) {
          this.scheduleRefresh(220);
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('knowledgeCards.storageFolder')) {
          this.scheduleRefresh(50);
        }
      }),
      vscode.workspace.onDidRenameFiles(triggerRefresh),
      vscode.workspace.onDidDeleteFiles(triggerRefresh),
      vscode.workspace.onDidChangeWorkspaceFolders(triggerRefresh),
    ];
  }

  /**
   * 綁定 TreeView 以即時在標題副標顯示目前統一存放資料夾路徑
   * @param {vscode.TreeView<DeckTreeItem | CardTreeItem>} view
   */
  attachTreeView(view) {
    this._treeView = view;
    this._updateViewDescription();
  }

  _updateViewDescription() {
    if (!this._treeView) return;
    const storage = resolveStorageFolder();
    this._treeView.description = `📁 ${storage.displayPath}`;
  }

  dispose() {
    clearTimeout(this._refreshTimer);
    for (const d of this._disposables) {
      d.dispose();
    }
  }

  /**
   * @param {number} [delayMs]
   */
  scheduleRefresh(delayMs = 80) {
    clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => {
      this._updateViewDescription();
      this._onDidChangeTreeData.fire();
    }, delayMs);
  }

  refresh() {
    clearTimeout(this._refreshTimer);
    this._updateViewDescription();
    this._onDidChangeTreeData.fire();
  }

  /**
   * @param {DeckTreeItem | CardTreeItem} element
   * @returns {vscode.TreeItem}
   */
  getTreeItem(element) {
    return element;
  }

  /**
   * @param {DeckTreeItem | CardTreeItem | undefined} element
   * @returns {Promise<Array<DeckTreeItem | CardTreeItem>>}
   */
  async getChildren(element) {
    if (!element) {
      this._updateViewDescription();
      const records = await loadAllWorkspaceDecks();
      await vscode.commands.executeCommand(
        'setContext',
        'knowledgeCards.emptyWorkspace',
        records.length === 0,
      );
      return records.map((rec) => new DeckTreeItem(rec));
    }

    if (element instanceof DeckTreeItem) {
      const fresh = await readDeckRecord(element.uri);
      const sortedCards = [...fresh.deck.cards].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
      return sortedCards.map((card) => new CardTreeItem(fresh.uri, fresh.deck.library.name, card));
    }

    return [];
  }
}

module.exports = {
  DeckTreeItem,
  CardTreeItem,
  KnowledgeCardsTreeProvider,
  formatLocalTime,
};
