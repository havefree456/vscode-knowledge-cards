// @ts-check
'use strict';

const vscode = require('vscode');
const { KCARDS_EXT } = require('./deckModel');
const {
  getUiLanguage,
  resolveStorageFolder,
  loadAllWorkspaceDecks,
  readDeckRecord,
} = require('./workspaceDecks');
const { t } = require('../media/i18n');

/** @typedef {import('./deckModel').KnowledgeCard} KnowledgeCard */
/** @typedef {import('./workspaceDecks').WorkspaceDeckRecord} WorkspaceDeckRecord */

/**
 * @param {string} iso
 * @param {'en' | 'zh-TW'} [lang]
 * @returns {string}
 */
function formatLocalTime(iso, lang) {
  const activeLang = lang || getUiLanguage();
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(activeLang === 'zh-TW' ? 'zh-TW' : 'en-US', {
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
   * @param {'en' | 'zh-TW'} lang
   */
  constructor(record, lang) {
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
      : `${t(lang, 'externalTag')} ${record.relativePath}`;

    if (record.parseError) {
      this.description = `${t(lang, 'jsonErrorDesc')} · ${locLabel}`;
      this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('problemsWarningIcon.foreground'));
    } else {
      this.description = `${t(lang, 'cardsCountUnit', record.deck.cards.length)} · ${locLabel}`;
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
    md.appendMarkdown(`- **${t(lang, 'ttFilePath')}**: \`${record.uri.fsPath}\`\n`);
    md.appendMarkdown(`- **${t(lang, 'ttCardCount')}**: ${t(lang, 'cardsCountUnit', record.deck.cards.length)}\n`);
    md.appendMarkdown(`- **${t(lang, 'ttCreated')}**: ${formatLocalTime(record.deck.library.createdAt, lang)}\n`);
    md.appendMarkdown(`- **${t(lang, 'ttUpdated')}**: ${formatLocalTime(record.deck.library.updatedAt, lang)}\n`);
    this.tooltip = md;

    this.command = {
      command: 'knowledgeCards.openDeck',
      title: 'Open Knowledge Card Library',
      arguments: [record.uri],
    };
  }
}

class CardTreeItem extends vscode.TreeItem {
  /**
   * @param {vscode.Uri} deckUri
   * @param {string} deckName
   * @param {KnowledgeCard} card
   * @param {'en' | 'zh-TW'} lang
   */
  constructor(deckUri, deckName, card, lang) {
    const label = card.pinned ? `★ ${card.title}` : card.title;
    super(label, vscode.TreeItemCollapsibleState.None);
    this.deckUri = deckUri;
    this.deckName = deckName;
    this.card = card;
    this.contextValue = 'card';
    this.iconPath = new vscode.ThemeIcon(card.pinned ? 'pinned' : 'note');

    const tagSummary = card.tags.length > 0
      ? card.tags.slice(0, 3).map((tag) => `#${tag}`).join(' ')
      : '';
    this.description = tagSummary || formatLocalTime(card.updatedAt, lang).slice(0, 10);

    const md = new vscode.MarkdownString(undefined, true);
    md.isTrusted = false;
    md.appendMarkdown(`### ${card.title}\n\n`);
    md.appendMarkdown(`- **${t(lang, 'ttLibrary')}**: ${deckName}\n`);
    md.appendMarkdown(`- **${t(lang, 'ttCreated')}**: ${formatLocalTime(card.createdAt, lang)}\n`);
    md.appendMarkdown(`- **${t(lang, 'ttUpdated')}**: ${formatLocalTime(card.updatedAt, lang)}\n`);
    if (card.tags.length > 0) {
      md.appendMarkdown(`- **${t(lang, 'ttTags')}**: ${card.tags.map((tag) => `\`#${tag}\``).join(' ')}\n`);
    }
    if (card.source) {
      md.appendMarkdown(`- **${t(lang, 'ttSource')}**: \`${card.source}\`\n`);
    }
    if (card.content.trim()) {
      const preview = card.content.trim().slice(0, 240);
      md.appendMarkdown(`\n---\n\n${preview}${card.content.trim().length > 240 ? '…' : ''}`);
    }
    this.tooltip = md;

    this.command = {
      command: 'knowledgeCards.openCard',
      title: 'Open & Edit Knowledge Card',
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
        if (
          e.affectsConfiguration('knowledgeCards.storageFolder') ||
          e.affectsConfiguration('knowledgeCards.language')
        ) {
          this.scheduleRefresh(50);
        }
      }),
      vscode.workspace.onDidRenameFiles(triggerRefresh),
      vscode.workspace.onDidDeleteFiles(triggerRefresh),
      vscode.workspace.onDidChangeWorkspaceFolders(triggerRefresh),
    ];
  }

  /**
   * @param {vscode.TreeView<DeckTreeItem | CardTreeItem>} view
   */
  attachTreeView(view) {
    this._treeView = view;
    this._updateViewDescription();
  }

  _updateViewDescription() {
    if (!this._treeView) return;
    const storage = resolveStorageFolder();
    const langBadge = getUiLanguage() === 'zh-TW' ? '中文' : 'EN';
    this._treeView.description = `📁 ${storage.displayPath} · ${langBadge}`;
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
    const lang = getUiLanguage();
    if (!element) {
      this._updateViewDescription();
      const records = await loadAllWorkspaceDecks();
      await vscode.commands.executeCommand(
        'setContext',
        'knowledgeCards.emptyWorkspace',
        records.length === 0,
      );
      return records.map((rec) => new DeckTreeItem(rec, lang));
    }

    if (element instanceof DeckTreeItem) {
      const fresh = await readDeckRecord(element.uri);
      const sortedCards = [...fresh.deck.cards].sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
      });
      return sortedCards.map((card) => new CardTreeItem(fresh.uri, fresh.deck.library.name, card, lang));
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
