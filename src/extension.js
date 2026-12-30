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
const { normalizeTablesInText } = require('../media/tableNormalizer');

const LAST_USED_DECK_KEY = 'knowledgeCards.lastUsedDeckUri';

/**
 * 從命令參數解析目標知識卡庫 Uri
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
      description: `${r.deck.cards.length} 張卡${r.uri.toString() === lastUri ? ' · 上次使用' : ''}`,
      detail: r.relativePath,
      uri: r.uri,
    }));

  if (options.allowCreate) {
    items.push({
      label: '$(new-file) ＋ 在統一資料夾建立新知識卡庫 (.kcards)…',
      description: `存放於 ${resolveStorageFolder().displayPath}`,
      createNew: true,
    });
  }

  if (items.length === 0) {
    vscode.window.showInformationMessage('目前統一存放資料夾中尚無 .kcards 知識卡庫，請先新增知識卡庫。');
    return null;
  }

  const picked = await vscode.window.showQuickPick(items, {
    title: options.promptTitle || '選擇知識卡庫 (.kcards)',
    placeHolder: '請選擇要操作的知識卡庫',
  });
  if (!picked) return null;

  if (picked.createNew) {
    return promptAndCreateDeck({ openAfterCreate: false });
  }
  return picked.uri ?? null;
}

/**
 * 在統一存放資料夾建立新 .kcards 知識卡庫檔案
 * @param {{ openAfterCreate?: boolean, sampleData?: boolean }} [opts]
 * @returns {Promise<vscode.Uri | null>}
 */
async function promptAndCreateDeck(opts = {}) {
  const openAfterCreate = opts.openAfterCreate ?? true;
  const isSample = Boolean(opts.sampleData);
  const storage = resolveStorageFolder();

  let deckName = '程式開發學習筆記（範例）';
  let description = '';

  if (!isSample) {
    const inputName = await vscode.window.showInputBox({
      title: `新增知識卡庫（統一存放於 ${storage.displayPath}/）`,
      prompt: '請輸入知識卡庫名稱（亦可輸入子資料夾如 verilog/axi-notes）',
      placeHolder: '例如：數位邏輯設計筆記',
      validateInput: (val) => (!val || !val.trim() ? '知識卡庫名稱不可為空白' : null),
    });
    if (!inputName) return null;
    deckName = inputName.trim();

    const inputDesc = await vscode.window.showInputBox({
      title: '知識卡庫說明（選填）',
      prompt: '輸入簡短主題說明，可直接按 Enter 略過',
      placeHolder: '記錄學習過程中的重點整理、規格表與程式碼摘錄',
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

  const displayTitle = segments[segments.length - 1].replace(/\.kcards$/i, '') || '知識卡庫';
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
    const overwrite = await vscode.window.showWarningMessage(
      `統一資料夾中已存在「${segments.join('/')}」，是否覆寫？`,
      { modal: true },
      '覆寫',
    );
    if (overwrite !== '覆寫') return null;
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
 * 將知識卡庫匯出為標準 Markdown 文件
 * @param {import('./deckModel').KnowledgeDeck} deck
 * @returns {string}
 */
function buildMarkdownExport(deck) {
  const lines = [
    `# ${deck.library.name}`,
    '',
  ];
  if (deck.library.description) {
    lines.push(`> ${deck.library.description}`, '');
  }
  lines.push(
    `- 知識卡數量：${deck.cards.length} 張`,
    `- 卡庫建立時間：${formatLocalTime(deck.library.createdAt)}`,
    `- 卡庫上次修改：${formatLocalTime(deck.library.updatedAt)}`,
    '',
    '---',
    '',
  );

  for (const card of deck.cards) {
    lines.push(`## ${card.pinned ? '★ ' : ''}${card.title}`, '');
    const meta = [
      `建立時間：${formatLocalTime(card.createdAt)}`,
      `上次修改：${formatLocalTime(card.updatedAt)}`,
    ];
    if (card.tags.length > 0) meta.push(`標籤：${card.tags.map((t) => `#${t}`).join(' ')}`);
    if (card.source) meta.push(`來源：\`${card.source}\``);
    lines.push(`*${meta.join(' ｜ ')}*`, '');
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

  const cfgSub = vscode.workspace.onDidChangeConfiguration((e) => {
    if (e.affectsConfiguration('knowledgeCards.chineseIme')) {
      deckEditorProvider.broadcastImeConfig();
    } else if (
      e.affectsConfiguration('knowledgeCards.storageFolder') ||
      e.affectsConfiguration('knowledgeCards.autoNormalizePastedTables')
    ) {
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

    // 1. 新增知識卡庫（統一存放於 storageFolder）
    register('knowledgeCards.createDeck', async () => {
      const uri = await promptAndCreateDeck({ openAfterCreate: true });
      if (uri) {
        await context.workspaceState.update(LAST_USED_DECK_KEY, uri.toString());
        treeProvider.scheduleRefresh();
      }
    }),

    // 2. 建立範例知識卡庫
    register('knowledgeCards.createSampleDeck', async () => {
      const uri = await promptAndCreateDeck({ openAfterCreate: true, sampleData: true });
      if (uri) {
        await context.workspaceState.update(LAST_USED_DECK_KEY, uri.toString());
        treeProvider.scheduleRefresh();
      }
    }),

    // 3. 設定統一存放知識卡庫的資料夾（支援資料夾對話框選擇、手動路徑與一鍵搬移既有卡庫）
    register('knowledgeCards.selectStorageFolder', async () => {
      const current = resolveStorageFolder();
      const action = await vscode.window.showQuickPick(
        [
          {
            label: '$(folder-opened) 瀏覽並選擇存放資料夾…',
            description: `目前：${current.displayPath}`,
            detail: '可選擇工作區內的子資料夾，或工作區外的跨專案共用資料夾',
            value: 'browse',
          },
          {
            label: '$(edit) 手動輸入資料夾路徑…',
            description: current.rawSetting,
            detail: '輸入相對路徑（如 knowledge-cards）或完整絕對路徑',
            value: 'input',
          },
          {
            label: `$(discard) 重設為預設資料夾 (${DEFAULT_STORAGE_FOLDER})`,
            detail: '存放在根目錄下的 knowledge-cards 資料夾',
            value: 'reset',
          },
        ],
        {
          title: '統一管理知識卡庫 — 設定存放資料夾',
          placeHolder: `目前統一存放位置：${current.uri.fsPath}`,
        },
      );

      if (!action) return;

      /** @type {string | undefined} */
      let nextSetting;

      if (action.value === 'reset') {
        nextSetting = DEFAULT_STORAGE_FOLDER;
      } else if (action.value === 'input') {
        const typed = await vscode.window.showInputBox({
          title: '輸入知識卡庫統一存放資料夾路徑',
          value: current.rawSetting,
          prompt: '相對路徑將建立於工作區根目錄下；絕對路徑可用於多專案共用同一卡庫目錄',
          validateInput: (v) => (!v || !v.trim() ? '路徑不可為空白' : null),
        });
        if (!typed) return;
        nextSetting = typed.trim();
      } else if (action.value === 'browse') {
        const picked = await vscode.window.showOpenDialog({
          title: '選擇統一存放知識卡庫 (.kcards) 的資料夾',
          defaultUri: current.uri,
          canSelectFiles: false,
          canSelectFolders: true,
          canSelectMany: false,
          openLabel: '設為知識卡庫資料夾',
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
      vscode.window.showInformationMessage(`知識卡庫統一存放資料夾已設為「${updated.displayPath}」。`);
    }),

    // 4. 跨卡庫全域搜尋所有知識卡 (Ctrl+Alt+F)
    register('knowledgeCards.searchAllCards', async () => {
      const records = await loadAllWorkspaceDecks();
      /** @type {Array<{ label: string, description: string, detail: string, deckUri: vscode.Uri, cardId: string }>} */
      const items = [];

      for (const rec of records) {
        if (rec.parseError) continue;
        for (const card of rec.deck.cards) {
          const tagsStr = card.tags.length > 0 ? card.tags.map((t) => `#${t}`).join(' ') : '';
          const snippet = card.content.replace(/\s+/g, ' ').trim().slice(0, 120);
          items.push({
            label: `${card.pinned ? '$(pinned) ' : '$(note) '}${card.title}`,
            description: `${rec.deck.library.name}${tagsStr ? ` · ${tagsStr}` : ''}`,
            detail: snippet || '（無內文）',
            deckUri: rec.uri,
            cardId: card.id,
          });
        }
      }

      if (items.length === 0) {
        vscode.window.showInformationMessage('目前所有知識卡庫中尚無任何知識卡。');
        return;
      }

      const picked = await vscode.window.showQuickPick(items, {
        title: `搜尋知識卡（共 ${items.length} 張）`,
        placeHolder: '輸入關鍵字搜尋標題、卡庫、標籤或筆記內文…',
        matchOnDescription: true,
        matchOnDetail: true,
      });

      if (picked) {
        await deckEditorProvider.openDeckInEditor(picked.deckUri, { cardId: picked.cardId });
      }
    }),

    // 5. 切換內建中文輸入法開關
    register('knowledgeCards.toggleChineseIme', async () => {
      const cfg = vscode.workspace.getConfiguration('knowledgeCards.chineseIme');
      const current = cfg.get('enabled', true);
      await imeService.setEnabled(!current);
      deckEditorProvider.broadcastImeConfig();
      vscode.window.showInformationMessage(
        !current ? '已啟用知識卡庫內建中文輸入法。' : '已停用知識卡庫內建中文輸入法。',
      );
    }),

    // 6. 複製知識卡庫檔案路徑（方便在 Claude Code CLI / ChipAgents 直接引用）
    register('knowledgeCards.copyDeckPath', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context, promptTitle: '選擇要複製路徑的知識卡庫' });
      if (!uri) return;

      const wsFolder = vscode.workspace.getWorkspaceFolder(uri);
      const copyStr = wsFolder
        ? vscode.workspace.asRelativePath(uri, false).replace(/\\/g, '/')
        : uri.fsPath;
      await vscode.env.clipboard.writeText(copyStr);
      vscode.window.showInformationMessage(`已複製卡庫路徑：${copyStr}`);
    }),

    // 7. 匯出知識卡庫為 Markdown (.md)
    register('knowledgeCards.exportMarkdown', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context, promptTitle: '選擇要匯出為 Markdown 的知識卡庫' });
      if (!uri) return;

      const rec = await readDeckRecord(uri);
      if (rec.parseError) {
        vscode.window.showErrorMessage(rec.parseError);
        return;
      }

      const defaultMdName = uri.fsPath.replace(/\.kcards$/i, '.md');
      const saveUri = await vscode.window.showSaveDialog({
        title: '匯出知識卡庫為 Markdown',
        defaultUri: vscode.Uri.file(defaultMdName),
        filters: { Markdown: ['md'] },
      });
      if (!saveUri) return;

      const mdText = buildMarkdownExport(rec.deck);
      await vscode.workspace.fs.writeFile(saveUri, Buffer.from(mdText, 'utf8'));
      const doc = await vscode.workspace.openTextDocument(saveUri);
      await vscode.window.showTextDocument(doc);
    }),

    // 8. 開啟知識卡庫視覺編輯器
    register('knowledgeCards.openDeck', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context, promptTitle: '開啟知識卡庫' });
      if (!uri) return;
      await context.workspaceState.update(LAST_USED_DECK_KEY, uri.toString());
      await deckEditorProvider.openDeckInEditor(uri);
    }),

    // 9. 切換為視覺編輯器 / 純文字 JSON 檢視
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

    // 10. 編輯知識卡庫名稱與說明
    register('knowledgeCards.editDeckMeta', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context, promptTitle: '選擇要編輯資訊的知識卡庫' });
      if (!uri) return;
      const rec = await readDeckRecord(uri);
      if (rec.parseError) {
        vscode.window.showErrorMessage(rec.parseError);
        return;
      }

      const nextName = await vscode.window.showInputBox({
        title: '編輯知識卡庫名稱',
        value: rec.deck.library.name,
        validateInput: (v) => (!v || !v.trim() ? '名稱不可為空白' : null),
      });
      if (!nextName) return;

      const nextDesc = await vscode.window.showInputBox({
        title: '編輯知識卡庫說明',
        value: rec.deck.library.description,
      });
      if (nextDesc === undefined) return;

      await mutateDeckAtUri(uri, (deck) => ({
        deck: updateDeckMeta(deck, { name: nextName, description: nextDesc }),
        result: true,
      }));
      treeProvider.scheduleRefresh();
      await deckEditorProvider.broadcastSharedRefresh();
      vscode.window.showInformationMessage(`已更新知識卡庫「${nextName.trim()}」的資訊。`);
    }),

    // 11. 移動知識卡庫位置（預設相對於統一存放資料夾）
    register('knowledgeCards.moveDeck', async (arg) => {
      const sourceUri = await resolveTargetDeckUri(arg, { context, promptTitle: '選擇要移動位置的知識卡庫' });
      if (!sourceUri) return;

      const storage = resolveStorageFolder();
      const currentRel = isPathInside(sourceUri.fsPath, storage.uri.fsPath)
        ? path.relative(storage.uri.fsPath, sourceUri.fsPath).replace(/\\/g, '/')
        : path.basename(sourceUri.fsPath);

      const newRelInput = await vscode.window.showInputBox({
        title: `移動知識卡庫（相對於統一資料夾 ${storage.displayPath}/）`,
        prompt: '輸入新檔名或子資料夾路徑（例如 archive/old-notes.kcards）；若原檔在外部，直接按 Enter 即可歸入統一資料夾',
        value: currentRel,
        ignoreFocusOut: true,
        validateInput: (val) => (!val || !val.trim() ? '請輸入目標路徑' : null),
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
          `已將知識卡庫移動至「${storage.displayPath}/${parts.join('/')}」。`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`移動知識卡庫失敗：${msg}`);
      }
    }),

    // 12. 刪除知識卡庫
    register('knowledgeCards.deleteDeck', async (arg, opts = {}) => {
      const uri = await resolveTargetDeckUri(arg, { context, promptTitle: '選擇要刪除的知識卡庫' });
      if (!uri) return;

      const rec = await readDeckRecord(uri);
      if (!opts?.skipConfirm) {
        const confirm = await vscode.window.showWarningMessage(
          `確定要刪除知識卡庫「${rec.deck.library.name}」（${rec.relativePath}，共 ${rec.deck.cards.length} 張知識卡）嗎？`,
          { modal: true },
          '確定刪除',
        );
        if (confirm !== '確定刪除') return;
      }

      try {
        await deleteDeckFile(uri);
        treeProvider.scheduleRefresh();
        await deckEditorProvider.broadcastSharedRefresh();
        vscode.window.showInformationMessage(`已刪除知識卡庫「${rec.deck.library.name}」。`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`刪除知識卡庫失敗：${msg}`);
      }
    }),

    // 13. 新增知識卡（開啟目標卡庫並切到左側建立模式，支援內建中文輸入法與多行表格貼上）
    register('knowledgeCards.addCard', async (arg) => {
      const deckUri = await resolveTargetDeckUri(arg, {
        context,
        promptTitle: '選擇要新增知識卡的目標卡庫',
        allowCreate: true,
      });
      if (!deckUri) return;

      await context.workspaceState.update(LAST_USED_DECK_KEY, deckUri.toString());
      await deckEditorProvider.openDeckInEditor(deckUri, { createMode: true });
    }),

    // 14. 學習過程快速摘錄：從編輯器選取文字建立知識卡 (Ctrl+Alt+K，亦自動修復 CLI 框線表格)
    register('knowledgeCards.captureSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) {
        vscode.window.showInformationMessage('請先在編輯器中選取要記錄為知識卡的文字或程式碼段落。');
        return;
      }

      const selectedText = editor.document.getText(editor.selection).trim();
      if (!selectedText) {
        vscode.window.showInformationMessage('選取的內容為空白。');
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
        promptTitle: '選擇要存入此學習摘錄的知識卡庫',
        allowCreate: true,
      });
      if (!deckUri) return;

      const defaultTag = !isProse && langId ? langId : '';
      const card = await mutateDeckAtUri(deckUri, (deck) => {
        const added = addCardToDeck(deck, {
          title: firstLineSuggestion || `${path.basename(editor.document.fileName)} 學習摘錄`,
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

    // 15. 開啟並聚焦特定知識卡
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

    // 16. 從側邊欄移動單張知識卡至其他卡庫
    register('knowledgeCards.moveCard', async (arg) => {
      if (!(arg instanceof CardTreeItem)) return;
      const sourceUri = arg.deckUri;
      const card = arg.card;

      const allDecks = await loadAllWorkspaceDecks();
      const candidates = allDecks.filter((d) => d.uri.toString() !== sourceUri.toString() && !d.parseError);

      /** @type {Array<{ label: string, description?: string, detail?: string, uri?: vscode.Uri, createNew?: boolean }>} */
      const items = candidates.map((d) => ({
        label: `$(book) ${d.deck.library.name}`,
        description: `${d.deck.cards.length} 張卡`,
        detail: d.relativePath,
        uri: d.uri,
      }));
      items.push({
        label: '$(new-file) ＋ 在統一資料夾建立新知識卡庫並移入…',
        createNew: true,
      });

      const picked = await vscode.window.showQuickPick(items, {
        title: `移動知識卡《${card.title}》`,
        placeHolder: '選擇要移入的目標知識卡庫',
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
        vscode.window.showErrorMessage('知識卡庫 JSON 解析失敗，無法移動知識卡。');
        return;
      }

      const moved = transferCardBetweenDecks(sourceRec.deck, targetRec.deck, card.id);
      if (!moved.movedCard) return;

      await writeDeckToUri(sourceUri, moved.sourceDeck);
      await writeDeckToUri(targetUri, moved.targetDeck);
      treeProvider.scheduleRefresh();
      await deckEditorProvider.broadcastSharedRefresh();
      vscode.window.showInformationMessage(
        `已將知識卡《${card.title}》移動至「${moved.targetDeck.library.name}」。`,
      );
    }),

    // 17. 從側邊欄刪除單張知識卡
    register('knowledgeCards.deleteCard', async (arg) => {
      if (!(arg instanceof CardTreeItem)) return;
      const confirm = await vscode.window.showWarningMessage(
        `確定要從「${arg.deckName}」刪除知識卡《${arg.card.title}》嗎？`,
        { modal: true },
        '確定刪除',
      );
      if (confirm !== '確定刪除') return;

      await mutateDeckAtUri(arg.deckUri, (deck) => {
        const res = deleteCardFromDeck(deck, arg.card.id);
        return { deck: res.deck, result: res.removedCard };
      });
      treeProvider.scheduleRefresh();
      await deckEditorProvider.broadcastSharedRefresh();
    }),

    // 18. 重新整理知識卡庫清單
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
