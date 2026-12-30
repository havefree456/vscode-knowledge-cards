// @ts-check
'use strict';

const path = require('path');
const vscode = require('vscode');
const {
  KCARDS_EXT,
  createEmptyDeck,
  createSampleDeckData,
  updateDeckMeta,
  addCardToDeck,
  deleteCardFromDeck,
  transferCardBetweenDecks,
  ensureKcardsFileName,
} = require('./deckModel');
const {
  DEFAULT_STORAGE_FOLDER,
  getUiLanguage,
  setUiLanguage,
  resolveStorageFolder,
  ensureStorageFolderExists,
  isPathInside,
  loadAllWorkspaceDecks,
  readDeckRecord,
  mutateDeckAtUri,
  writeDeckToUri,
  createDeckFile,
  moveDeckFile,
  deleteDeckFile,
  updateStorageFolderSetting,
} = require('./workspaceDecks');
const {
  DeckTreeItem,
  CardTreeItem,
  KnowledgeCardsTreeProvider,
  formatLocalTime,
} = require('./explorerView');
const {
  DECK_EDITOR_VIEW_TYPE,
  DeckEditorProvider,
} = require('./deckEditorProvider');
const { ImeHostService } = require('./imeHostService');
const {
  bindSettingsContext,
  syncOverrideOnExternalConfigChange,
} = require('./settingsStore');
const { normalizeTablesInText } = require('../media/tableNormalizer');
const { t } = require('../media/i18n');

const LAST_USED_DECK_KEY = 'knowledgeCards.lastUsedDeckUri';

/**
 * @param {unknown} arg
 * @param {{ promptTitle?: string, allowCreate?: boolean, context: vscode.ExtensionContext }} options
 * @returns {Promise<vscode.Uri | null>}
 */
async function resolveTargetDeckUri(arg, options) {
  if (arg instanceof vscode.Uri) {
    return arg;
  }
  if (arg instanceof DeckTreeItem) {
    return arg.uri;
  }
  if (arg && typeof arg === 'object' && 'uri' in arg && /** @type {any} */ (arg).uri instanceof vscode.Uri) {
    return /** @type {any} */ (arg).uri;
  }

  const activeDocUri = vscode.window.activeTextEditor?.document.uri;
  if (activeDocUri && activeDocUri.path.toLowerCase().endsWith(KCARDS_EXT)) {
    return activeDocUri;
  }

  const lang = getUiLanguage();
  const records = await loadAllWorkspaceDecks();
  const lastUri = options.context.workspaceState.get(LAST_USED_DECK_KEY, '');

  /** @type {Array<{ label: string, description?: string, detail?: string, uri?: vscode.Uri, createNew?: boolean }>} */
  const items = records
    .sort((a, b) => {
      if (a.uri.toString() === lastUri) return -1;
      if (b.uri.toString() === lastUri) return 1;
      return 0;
    })
    .map((r) => ({
      label: `$(book) ${r.deck.library.name}`,
      description: `${t(lang, 'cardsCountUnit', r.deck.cards.length)}${r.uri.toString() === lastUri ? ` · ${t(lang, 'lastUsedTag')}` : ''}`,
      detail: r.relativePath,
      uri: r.uri,
    }));

  if (options.allowCreate) {
    items.push({
      label: t(lang, 'createNewDeckPick'),
      description: t(lang, 'storedInDetail', resolveStorageFolder().displayPath),
      createNew: true,
    });
  }

  if (items.length === 0) {
    vscode.window.showInformationMessage(t(lang, 'noDecksInfo'));
    return null;
  }

  const picked = await vscode.window.showQuickPick(items, {
    title: options.promptTitle || t(lang, 'selectDeckTitle'),
    placeHolder: t(lang, 'selectDeckPlaceholder'),
  });
  if (!picked) return null;

  if (picked.createNew) {
    return promptAndCreateDeck({ openAfterCreate: false });
  }
  return picked.uri ?? null;
}

/**
 * @param {{ openAfterCreate?: boolean, sampleData?: boolean }} [opts]
 * @returns {Promise<vscode.Uri | null>}
 */
async function promptAndCreateDeck(opts = {}) {
  const openAfterCreate = opts.openAfterCreate ?? true;
  const isSample = Boolean(opts.sampleData);
  const lang = getUiLanguage();
  const storage = resolveStorageFolder();

  let deckName = t(lang, 'sampleDeckName');
  let description = '';

  if (!isSample) {
    const inputName = await vscode.window.showInputBox({
      title: t(lang, 'createDeckInputTitle', storage.displayPath),
      prompt: t(lang, 'createDeckInputPrompt'),
      placeHolder: t(lang, 'createDeckInputPlaceholder'),
      validateInput: (val) => (!val || !val.trim() ? t(lang, 'nameEmptyError') : null),
    });
    if (!inputName) return null;
    deckName = inputName.trim();

    const inputDesc = await vscode.window.showInputBox({
      title: t(lang, 'createDeckDescTitle'),
      prompt: t(lang, 'createDeckDescPrompt'),
      placeHolder: t(lang, 'createDeckDescPlaceholder'),
    });
    if (inputDesc === undefined) return null;
    description = inputDesc.trim();
  }

  await ensureStorageFolderExists();

  const rawPath = isSample ? 'study-sample' : deckName;
  const segments = rawPath
    .replace(/\\/g, '/')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return null;

  const displayTitle = segments[segments.length - 1].replace(/\.kcards$/i, '') || t(lang, 'untitledDeck');
  segments[segments.length - 1] = ensureKcardsFileName(segments[segments.length - 1]);
  const targetUri = vscode.Uri.joinPath(storage.uri, ...segments);

  let exists = false;
  try {
    await vscode.workspace.fs.stat(targetUri);
    exists = true;
  } catch {
    exists = false;
  }

  if (exists) {
    const overwriteLabel = t(lang, 'overwriteBtn');
    const overwrite = await vscode.window.showWarningMessage(
      t(lang, 'overwriteWarn', segments.join('/')),
      { modal: true },
      overwriteLabel,
    );
    if (overwrite !== overwriteLabel) return null;
  }

  const deck = isSample
    ? createSampleDeckData()
    : createEmptyDeck({ name: displayTitle, description });

  await createDeckFile(targetUri, deck);

  if (openAfterCreate) {
    await vscode.commands.executeCommand('vscode.openWith', targetUri, DECK_EDITOR_VIEW_TYPE);
  }
  return targetUri;
}

/**
 * @param {import('./deckModel').KnowledgeDeck} deck
 * @param {'en' | 'zh-TW'} lang
 * @returns {string}
 */
function buildMarkdownExport(deck, lang) {
  const lines = [`# ${deck.library.name}`, ''];
  if (deck.library.description) {
    lines.push(`> ${deck.library.description}`, '');
  }
  lines.push(
    `- ${t(lang, 'ttCardCount')}: ${t(lang, 'cardsCountUnit', deck.cards.length)}`,
    `- ${t(lang, 'ttCreated')}: ${formatLocalTime(deck.library.createdAt, lang)}`,
    `- ${t(lang, 'ttUpdated')}: ${formatLocalTime(deck.library.updatedAt, lang)}`,
    '',
    '---',
    '',
  );

  for (const card of deck.cards) {
    lines.push(`## ${card.pinned ? '★ ' : ''}${card.title}`, '');
    const meta = [
      `${t(lang, 'ttCreated')}: ${formatLocalTime(card.createdAt, lang)}`,
      `${t(lang, 'ttUpdated')}: ${formatLocalTime(card.updatedAt, lang)}`,
    ];
    if (card.tags.length > 0) meta.push(`${t(lang, 'ttTags')}: ${card.tags.map((tag) => `#${tag}`).join(' ')}`);
    if (card.source) meta.push(`${t(lang, 'ttSource')}: \`${card.source}\``);
    lines.push(`*${meta.join(' | ')}*`, '');
    if (card.content.trim()) {
      lines.push(card.content.trim(), '');
    }
    lines.push('---', '');
  }
  return lines.join('\n');
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  bindSettingsContext(context);
  const imeService = new ImeHostService(context);
  const treeProvider = new KnowledgeCardsTreeProvider();
  const deckEditorProvider = new DeckEditorProvider(context, imeService, {
    onTreeChanged: () => treeProvider.scheduleRefresh(),
  });

  const treeView = vscode.window.createTreeView('knowledgeCards.explorer', {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
  });
  treeProvider.attachTreeView(treeView);

  const cfgSub = vscode.workspace.onDidChangeConfiguration(async (e) => {
    if (e.affectsConfiguration('knowledgeCards.chineseIme')) {
      if (e.affectsConfiguration('knowledgeCards.chineseIme.enabled')) {
        await syncOverrideOnExternalConfigChange(vscode, 'knowledgeCards.chineseIme', 'enabled', { context });
      }
      deckEditorProvider.broadcastImeConfig();
    } else if (e.affectsConfiguration('knowledgeCards.language')) {
      await syncOverrideOnExternalConfigChange(vscode, 'knowledgeCards', 'language', { context });
      deckEditorProvider.broadcastLanguage();
      treeProvider.refresh();
    } else if (
      e.affectsConfiguration('knowledgeCards.storageFolder') ||
      e.affectsConfiguration('knowledgeCards.autoNormalizePastedTables')
    ) {
      if (e.affectsConfiguration('knowledgeCards.storageFolder')) {
        const hasWorkspace = Boolean(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0);
        await syncOverrideOnExternalConfigChange(vscode, 'knowledgeCards', 'storageFolder', {
          context,
          useWorkspaceMemento: hasWorkspace,
        });
      }
      deckEditorProvider.broadcastSharedRefresh();
    }
  });

  /**
   * @param {string} id
   * @param {(...args: any[]) => any} handler
   */
  const register = (id, handler) => vscode.commands.registerCommand(id, handler);

  context.subscriptions.push(
    cfgSub,
    treeProvider,
    treeView,
    deckEditorProvider,
    vscode.window.registerCustomEditorProvider(DECK_EDITOR_VIEW_TYPE, deckEditorProvider, {
      supportsMultipleEditorsPerDocument: false,
      webviewOptions: { retainContextWhenHidden: true },
    }),

    // 1. Create Deck
    register('knowledgeCards.createDeck', async () => {
      const uri = await promptAndCreateDeck({ openAfterCreate: true });
      if (uri) {
        await context.workspaceState.update(LAST_USED_DECK_KEY, uri.toString());
        treeProvider.scheduleRefresh();
      }
    }),

    // 2. Create Sample Deck
    register('knowledgeCards.createSampleDeck', async () => {
      const uri = await promptAndCreateDeck({ openAfterCreate: true, sampleData: true });
      if (uri) {
        await context.workspaceState.update(LAST_USED_DECK_KEY, uri.toString());
        treeProvider.scheduleRefresh();
      }
    }),

    // 3. Switch Language (English default <-> 繁體中文)
    register('knowledgeCards.switchLanguage', async () => {
      const current = getUiLanguage();
      const picked = await vscode.window.showQuickPick(
        [
          {
            label: '$(globe) English',
            description: current === 'en' ? '✓ Active (Default)' : 'Default',
            value: 'en',
          },
          {
            label: '$(globe) 繁體中文 (Traditional Chinese)',
            description: current === 'zh-TW' ? '✓ 目前使用中' : '',
            value: 'zh-TW',
          },
        ],
        {
          title: t(current, 'langPickTitle'),
        },
      );
      if (!picked) return;

      await setUiLanguage(picked.value);
      deckEditorProvider.broadcastLanguage();
      treeProvider.refresh();
      vscode.window.showInformationMessage(t(picked.value, 'langChangedInfo'));
    }),

    // 4. Configure Unified Storage Folder
    register('knowledgeCards.selectStorageFolder', async () => {
      const lang = getUiLanguage();
      const current = resolveStorageFolder();
      const action = await vscode.window.showQuickPick(
        [
          {
            label: t(lang, 'folderPickBrowse'),
            description: t(lang, 'folderPickCurrent', current.displayPath),
            detail: t(lang, 'folderPickBrowseDetail'),
            value: 'browse',
          },
          {
            label: t(lang, 'folderPickInput'),
            description: current.rawSetting,
            detail: t(lang, 'folderPickInputDetail'),
            value: 'input',
          },
          {
            label: t(lang, 'folderPickReset', DEFAULT_STORAGE_FOLDER),
            detail: t(lang, 'folderPickResetDetail'),
            value: 'reset',
          },
        ],
        {
          title: t(lang, 'folderPickTitle'),
          placeHolder: t(lang, 'folderPickPlaceholder', current.uri.fsPath),
        },
      );

      if (!action) return;

      /** @type {string | undefined} */
      let nextSetting;

      if (action.value === 'reset') {
        nextSetting = DEFAULT_STORAGE_FOLDER;
      } else if (action.value === 'input') {
        const typed = await vscode.window.showInputBox({
          title: t(lang, 'folderInputTitle'),
          value: current.rawSetting,
          prompt: t(lang, 'folderInputPrompt'),
          validateInput: (v) => (!v || !v.trim() ? t(lang, 'nameEmptyError') : null),
        });
        if (!typed) return;
        nextSetting = typed.trim();
      } else if (action.value === 'browse') {
        const picked = await vscode.window.showOpenDialog({
          title: t(lang, 'folderDialogTitle'),
          defaultUri: current.uri,
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
          openLabel: t(lang, 'folderDialogBtn'),
        });
        if (!picked || picked.length === 0) return;

        const chosenFsPath = picked[0].fsPath;
        const wsRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (wsRoot && isPathInside(chosenFsPath, wsRoot)) {
          nextSetting = path.relative(wsRoot, chosenFsPath).replace(/\\/g, '/');
        } else if (wsRoot && path.normalize(chosenFsPath).toLowerCase() === path.normalize(wsRoot).toLowerCase()) {
          nextSetting = '.';
        } else {
          nextSetting = chosenFsPath;
        }
      }

      if (!nextSetting) return;
      const updated = await updateStorageFolderSetting(nextSetting);
      treeProvider.refresh();
      await deckEditorProvider.broadcastSharedRefresh();
      vscode.window.showInformationMessage(t(getUiLanguage(), 'folderUpdatedInfo', updated.displayPath));
    }),

    // 5. Search All Cards Across Libraries (Ctrl+Alt+F)
    register('knowledgeCards.searchAllCards', async () => {
      const lang = getUiLanguage();
      const records = await loadAllWorkspaceDecks();
      /** @type {Array<{ label: string, description: string, detail: string, deckUri: vscode.Uri, cardId: string }>} */
      const items = [];

      for (const rec of records) {
        if (rec.parseError) continue;
        for (const card of rec.deck.cards) {
          const tagsStr = card.tags.length > 0 ? card.tags.map((tag) => `#${tag}`).join(' ') : '';
          const snippet = card.content.replace(/\s+/g, ' ').trim().slice(0, 120);
          items.push({
            label: `${card.pinned ? '$(pinned) ' : '$(note) '}${card.title}`,
            description: `${rec.deck.library.name}${tagsStr ? ` · ${tagsStr}` : ''}`,
            detail: snippet || t(lang, 'emptyMarkdown'),
            deckUri: rec.uri,
            cardId: card.id,
          });
        }
      }

      if (items.length === 0) {
        vscode.window.showInformationMessage(t(lang, 'noCardsInWorkspace'));
        return;
      }

      const picked = await vscode.window.showQuickPick(items, {
        title: t(lang, 'searchAllTitle', items.length),
        placeHolder: t(lang, 'searchAllPlaceholder'),
        matchOnDescription: true,
        matchOnDetail: true,
      });

      if (picked) {
        await deckEditorProvider.openDeckInEditor(picked.deckUri, { cardId: picked.cardId });
      }
    }),

    // 6. Toggle Built-in Chinese IME
    register('knowledgeCards.toggleChineseIme', async () => {
      const lang = getUiLanguage();
      const current = imeService.isEnabled();
      await imeService.setEnabled(!current);
      deckEditorProvider.broadcastImeConfig();
      vscode.window.showInformationMessage(
        !current ? t(lang, 'imeEnabledToast') : t(lang, 'imeDisabledToast'),
      );
    }),

    // 7. Copy Library Path
    register('knowledgeCards.copyDeckPath', async (arg) => {
      const lang = getUiLanguage();
      const uri = await resolveTargetDeckUri(arg, { context });
      if (!uri) return;

      const wsFolder = vscode.workspace.getWorkspaceFolder(uri);
      const copyStr = wsFolder
        ? vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/')
        : uri.fsPath;
      await vscode.env.clipboard.writeText(copyStr);
      vscode.window.showInformationMessage(t(lang, 'copiedPathInfo', copyStr));
    }),

    // 8. Export Library as Markdown
    register('knowledgeCards.exportMarkdown', async (arg) => {
      const lang = getUiLanguage();
      const uri = await resolveTargetDeckUri(arg, { context });
      if (!uri) return;

      const rec = await readDeckRecord(uri);
      if (rec.parseError) {
        vscode.window.showErrorMessage(rec.parseError);
        return;
      }

      const defaultMdName = uri.fsPath.replace(/\.kcards$/i, '.md');
      const saveUri = await vscode.window.showSaveDialog({
        title: t(lang, 'exportMdTitle'),
        defaultUri: vscode.Uri.file(defaultMdName),
        filters: { Markdown: ['md'] },
      });
      if (!saveUri) return;

      const mdText = buildMarkdownExport(rec.deck, lang);
      await vscode.workspace.fs.writeFile(saveUri, Buffer.from(mdText, 'utf8'));
      const doc = await vscode.workspace.openTextDocument(saveUri);
      await vscode.window.showTextDocument(doc);
    }),

    // 9. Open Deck
    register('knowledgeCards.openDeck', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context });
      if (!uri) return;
      await context.workspaceState.update(LAST_USED_DECK_KEY, uri.toString());
      await deckEditorProvider.openDeckInEditor(uri);
    }),

    // 10. Visual / Raw JSON Switchers
    register('knowledgeCards.openVisualEditor', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context });
      if (uri) {
        await vscode.commands.executeCommand('vscode.openWith', uri, DECK_EDITOR_VIEW_TYPE);
      }
    }),

    register('knowledgeCards.openRawJson', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context });
      if (uri) {
        await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
      }
    }),

    // 11. Edit Library Metadata
    register('knowledgeCards.editDeckMeta', async (arg) => {
      const lang = getUiLanguage();
      const uri = await resolveTargetDeckUri(arg, { context });
      if (!uri) return;
      const rec = await readDeckRecord(uri);
      if (rec.parseError) {
        vscode.window.showErrorMessage(rec.parseError);
        return;
      }

      const nextName = await vscode.window.showInputBox({
        title: t(lang, 'editDeckNameTitle'),
        value: rec.deck.library.name,
        validateInput: (v) => (!v || !v.trim() ? t(lang, 'nameEmptyError') : null),
      });
      if (!nextName) return;

      const nextDesc = await vscode.window.showInputBox({
        title: t(lang, 'editDeckDescTitle'),
        value: rec.deck.library.description,
      });
      if (nextDesc === undefined) return;

      await mutateDeckAtUri(uri, (deck) => ({
        deck: updateDeckMeta(deck, { name: nextName, description: nextDesc }),
        result: true,
      }));
      treeProvider.scheduleRefresh();
      await deckEditorProvider.broadcastSharedRefresh();
      vscode.window.showInformationMessage(t(lang, 'updatedDeckInfo', nextName.trim()));
    }),

    // 12. Move Library Location
    register('knowledgeCards.moveDeck', async (arg) => {
      const lang = getUiLanguage();
      const sourceUri = await resolveTargetDeckUri(arg, { context });
      if (!sourceUri) return;

      const storage = resolveStorageFolder();
      const currentRel = isPathInside(sourceUri.fsPath, storage.uri.fsPath)
        ? path.relative(storage.uri.fsPath, sourceUri.fsPath).replace(/\\/g, '/')
        : path.basename(sourceUri.fsPath);

      const newRelInput = await vscode.window.showInputBox({
        title: t(lang, 'moveDeckTitle', storage.displayPath),
        prompt: t(lang, 'moveDeckPrompt'),
        value: currentRel,
        ignoreFocusOut: true,
        validateInput: (val) => (!val || !val.trim() ? t(lang, 'nameEmptyError') : null),
      });
      if (!newRelInput) return;

      const parts = newRelInput
        .replace(/\\/g, '/')
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length === 0) return;
      parts[parts.length - 1] = ensureKcardsFileName(parts[parts.length - 1]);
      const targetUri = vscode.Uri.joinPath(storage.uri, ...parts);

      if (targetUri.toString() === sourceUri.toString()) {
        return;
      }

      try {
        await moveDeckFile(sourceUri, targetUri);
        await context.workspaceState.update(LAST_USED_DECK_KEY, targetUri.toString());
        treeProvider.scheduleRefresh();
        await deckEditorProvider.broadcastSharedRefresh();
        vscode.window.showInformationMessage(
          t(lang, 'movedDeckInfo', `${storage.displayPath}/${parts.join('/')}`),
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(msg);
      }
    }),

    // 13. Delete Library
    register('knowledgeCards.deleteDeck', async (arg, opts = {}) => {
      const lang = getUiLanguage();
      const uri = await resolveTargetDeckUri(arg, { context });
      if (!uri) return;

      const rec = await readDeckRecord(uri);
      if (!opts?.skipConfirm) {
        const delBtn = t(lang, 'confirmDeleteBtn');
        const confirm = await vscode.window.showWarningMessage(
          t(lang, 'deleteDeckConfirm', rec.deck.library.name, rec.relativePath, rec.deck.cards.length),
          { modal: true },
          delBtn,
        );
        if (confirm !== delBtn) return;
      }

      try {
        await deleteDeckFile(uri);
        treeProvider.scheduleRefresh();
        await deckEditorProvider.broadcastSharedRefresh();
        vscode.window.showInformationMessage(t(lang, 'deletedDeckInfo', rec.deck.library.name));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(msg);
      }
    }),

    // 14. Add Card (focuses Left Create Mode)
    register('knowledgeCards.addCard', async (arg) => {
      const deckUri = await resolveTargetDeckUri(arg, {
        context,
        allowCreate: true,
      });
      if (!deckUri) return;

      await context.workspaceState.update(LAST_USED_DECK_KEY, deckUri.toString());
      await deckEditorProvider.openDeckInEditor(deckUri, { createMode: true });
    }),

    // 15. Capture Selection (Ctrl+Alt+K)
    register('knowledgeCards.captureSelection', async () => {
      const lang = getUiLanguage();
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) {
        vscode.window.showInformationMessage(t(lang, 'selectTextFirstInfo'));
        return;
      }

      const selectedText = editor.document.getText(editor.selection).trim();
      if (!selectedText) {
        vscode.window.showInformationMessage(t(lang, 'selectTextFirstInfo'));
        return;
      }

      const relDocPath = vscode.workspace.asRelativePath(editor.document.uri, false).replace(/\\/g, '/');
      const startLine = editor.selection.start.line + 1;
      const endLine = editor.selection.end.line + 1;
      const sourceRef = startLine === endLine
        ? `${relDocPath}:${startLine}`
        : `${relDocPath}:${startLine}-${endLine}`;

      const langId = editor.document.languageId;
      const isProse = langId === 'markdown' || langId === 'plaintext';
      const formattedContent = isProse
        ? normalizeTablesInText(selectedText).text
        : `\`\`\`${langId}\n${selectedText}\n\`\`\``;

      const firstLineSuggestion = selectedText
        .split(/\r?\n/)[0]
        .replace(/^[#/*\-\s│╭┌+]+/, '')
        .trim()
        .slice(0, 60);

      const deckUri = await resolveTargetDeckUri(undefined, {
        context,
        allowCreate: true,
      });
      if (!deckUri) return;

      const defaultTag = !isProse && langId ? langId : '';
      const card = await mutateDeckAtUri(deckUri, (deck) => {
        const added = addCardToDeck(deck, {
          title: firstLineSuggestion || t(lang, 'captureDefaultTitle', path.basename(editor.document.fileName)),
          content: formattedContent,
          tags: defaultTag ? [defaultTag] : [],
          source: sourceRef,
        });
        return { deck: added.deck, result: added.card };
      });

      await context.workspaceState.update(LAST_USED_DECK_KEY, deckUri.toString());
      treeProvider.scheduleRefresh();
      await deckEditorProvider.openDeckInEditor(deckUri, { cardId: card.id });
    }),

    // 16. Open Card
    register('knowledgeCards.openCard', async (arg) => {
      if (arg instanceof CardTreeItem) {
        await deckEditorProvider.openDeckInEditor(arg.deckUri, { cardId: arg.card.id });
        return;
      }
      if (arg && typeof arg === 'object' && arg.deckUri && arg.cardId) {
        const uri = arg.deckUri instanceof vscode.Uri ? arg.deckUri : vscode.Uri.parse(String(arg.deckUri));
        await deckEditorProvider.openDeckInEditor(uri, { cardId: String(arg.cardId) });
      }
    }),

    // 17. Move Card from TreeView
    register('knowledgeCards.moveCard', async (arg) => {
      if (!(arg instanceof CardTreeItem)) return;
      const lang = getUiLanguage();
      const sourceUri = arg.deckUri;
      const card = arg.card;

      const allDecks = await loadAllWorkspaceDecks();
      const candidates = allDecks.filter((d) => d.uri.toString() !== sourceUri.toString() && !d.parseError);

      /** @type {Array<{ label: string, description?: string, detail?: string, uri?: vscode.Uri, createNew?: boolean }>} */
      const items = candidates.map((d) => ({
        label: `$(book) ${d.deck.library.name}`,
        description: t(lang, 'cardsCountUnit', d.deck.cards.length),
        detail: d.relativePath,
        uri: d.uri,
      }));
      items.push({
        label: t(lang, 'createNewDeckPick'),
        createNew: true,
      });

      const picked = await vscode.window.showQuickPick(items, {
        title: t(lang, 'moveCardPickTitle', card.title),
        placeHolder: t(lang, 'moveCardPickPlaceholder'),
      });
      if (!picked) return;

      const targetUri = picked.createNew
        ? await promptAndCreateDeck({ openAfterCreate: false })
        : picked.uri;
      if (!targetUri) return;

      const [sourceRec, targetRec] = await Promise.all([
        readDeckRecord(sourceUri),
        readDeckRecord(targetUri),
      ]);
      if (sourceRec.parseError || targetRec.parseError) {
        vscode.window.showErrorMessage(sourceRec.parseError || targetRec.parseError || 'JSON Error');
        return;
      }

      const moved = transferCardBetweenDecks(sourceRec.deck, targetRec.deck, card.id);
      if (!moved.movedCard) return;

      await writeDeckToUri(sourceUri, moved.sourceDeck);
      await writeDeckToUri(targetUri, moved.targetDeck);
      treeProvider.scheduleRefresh();
      await deckEditorProvider.broadcastSharedRefresh();
      vscode.window.showInformationMessage(
        t(lang, 'cardMovedToast', card.title, moved.targetDeck.library.name),
      );
    }),

    // 18. Delete Card from TreeView
    register('knowledgeCards.deleteCard', async (arg) => {
      if (!(arg instanceof CardTreeItem)) return;
      const lang = getUiLanguage();
      const delBtn = t(lang, 'confirmDeleteBtn');
      const confirm = await vscode.window.showWarningMessage(
        t(lang, 'deleteCardConfirm', arg.card.title, arg.deckName),
        { modal: true },
        delBtn,
      );
      if (confirm !== delBtn) return;

      await mutateDeckAtUri(arg.deckUri, (deck) => {
        const res = deleteCardFromDeck(deck, arg.card.id);
        return { deck: res.deck, result: res.removedCard };
      });
      treeProvider.scheduleRefresh();
      await deckEditorProvider.broadcastSharedRefresh();
    }),

    // 19. Refresh Explorer
    register('knowledgeCards.refreshExplorer', () => {
      treeProvider.refresh();
    }),
  );
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
};
