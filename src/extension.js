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
  loadAllWorkspaceDecks,
  readDeckRecord,
  mutateDeckAtUri,
  writeDeckToUri,
  createDeckFile,
  moveDeckFile,
  deleteDeckFile,
} = require('./workspaceDecks');
const {
  DeckTreeItem,
  CardTreeItem,
  KnowledgeCardsTreeProvider,
} = require('./explorerView');
const {
  DECK_EDITOR_VIEW_TYPE,
  DeckEditorProvider,
} = require('./deckEditorProvider');
const { AiQaPanelManager } = require('./aiQaPanel');
const { configureAiInteractive } = require('./aiService');

const LAST_USED_DECK_KEY = 'knowledgeCards.lastUsedDeckUri';

/**
 * 從命令參數（Uri、DeckTreeItem 或 undefined）解析目標知識卡庫 Uri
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
      label: '$(new-file) ＋ 建立新的知識卡庫 (.kcards)…',
      description: '建立新檔案並使用',
      createNew: true,
    });
  }

  if (items.length === 0) {
    vscode.window.showInformationMessage('目前工作區尚無 .kcards 知識卡庫檔案，請先新增知識卡庫。');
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
 * 互動式建立新 .kcards 知識卡庫檔案
 * @param {{ openAfterCreate?: boolean, sampleData?: boolean }} [opts]
 * @returns {Promise<vscode.Uri | null>}
 */
async function promptAndCreateDeck(opts = {}) {
  const openAfterCreate = opts.openAfterCreate ?? true;
  const isSample = Boolean(opts.sampleData);

  let deckName = '程式開發學習筆記（範例）';
  let description = '';

  if (!isSample) {
    const inputName = await vscode.window.showInputBox({
      title: '新增知識卡庫 (.kcards)',
      prompt: '請輸入知識卡庫名稱（例如：演算法筆記、React 學習卡庫）',
      placeHolder: '我的學習知識卡庫',
      validateInput: (val) => (!val || !val.trim() ? '知識卡庫名稱不可為空白' : null),
    });
    if (!inputName) return null;
    deckName = inputName.trim();

    const inputDesc = await vscode.window.showInputBox({
      title: '知識卡庫說明（選填）',
      prompt: '輸入簡短主題說明，可直接按 Enter 略過',
      placeHolder: '記錄課堂、文件或專案實作學到的核心觀念',
    });
    if (inputDesc === undefined) return null;
    description = inputDesc.trim();
  }

  const defaultFileName = ensureKcardsFileName(isSample ? 'study-sample' : deckName);
  const folders = vscode.workspace.workspaceFolders;
  /** @type {vscode.Uri | undefined} */
  let targetUri;

  if (folders && folders.length > 0) {
    let baseFolderUri = folders[0].uri;
    if (folders.length > 1) {
      const pickedFolder = await vscode.window.showWorkspaceFolderPick({
        placeHolder: '選擇要存放知識卡庫的工作區資料夾',
      });
      if (!pickedFolder) return null;
      baseFolderUri = pickedFolder.uri;
    }

    const relPathInput = await vscode.window.showInputBox({
      title: '知識卡庫檔案相對路徑 (.kcards)',
      prompt: '可指定子資料夾路徑（例如 notes/js-study.kcards），副檔名將自動設為 .kcards',
      value: defaultFileName,
      ignoreFocusOut: true,
    });
    if (!relPathInput) return null;

    const segments = relPathInput
      .replace(/\\/g, '/')
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) return null;
    segments[segments.length - 1] = ensureKcardsFileName(segments[segments.length - 1]);
    targetUri = vscode.Uri.joinPath(baseFolderUri, ...segments);
  } else {
    targetUri = await vscode.window.showSaveDialog({
      title: '儲存新知識卡庫 (.kcards)',
      defaultUri: vscode.Uri.file(defaultFileName),
      filters: { '知識卡庫 (Knowledge Cards)': ['kcards'] },
    });
  }

  if (!targetUri) return null;

  // 檢查是否已存在同名檔案，避免意外覆寫既有卡庫
  let exists = false;
  try {
    await vscode.workspace.fs.stat(targetUri);
    exists = true;
  } catch {
    exists = false;
  }

  if (exists) {
    const overwrite = await vscode.window.showWarningMessage(
      `檔案「${vscode.workspace.asRelativePath(targetUri)}」已存在，是否覆寫？`,
      { modal: true },
      '覆寫',
    );
    if (overwrite !== '覆寫') return null;
  }

  const deck = isSample
    ? createSampleDeckData()
    : createEmptyDeck({ name: deckName, description });

  await createDeckFile(targetUri, deck);

  if (openAfterCreate) {
    await vscode.commands.executeCommand('vscode.openWith', targetUri, DECK_EDITOR_VIEW_TYPE);
  }
  return targetUri;
}

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  const treeProvider = new KnowledgeCardsTreeProvider();
  const deckEditorProvider = new DeckEditorProvider(context, {
    onTreeChanged: () => treeProvider.scheduleRefresh(),
  });
  const aiQaManager = new AiQaPanelManager(context, {
    openCardInDeck: async (uri, cardId) => {
      await deckEditorProvider.openDeckInEditor(uri, { cardId, tab: 'studio' });
    },
    onAiConfigSaved: async () => {
      await deckEditorProvider.broadcastSharedRefresh();
    },
  });

  const treeView = vscode.window.createTreeView('knowledgeCards.explorer', {
    treeDataProvider: treeProvider,
    showCollapseAll: true,
  });

  /**
   * @param {string} id
   * @param {(...args: any[]) => any} handler
   */
  const register = (id, handler) => vscode.commands.registerCommand(id, handler);

  context.subscriptions.push(
    treeProvider,
    treeView,
    deckEditorProvider,
    aiQaManager,
    vscode.window.registerCustomEditorProvider(DECK_EDITOR_VIEW_TYPE, deckEditorProvider, {
      supportsMultipleEditorsPerDocument: false,
      webviewOptions: { retainContextWhenHidden: true },
    }),

    // 1. 新增知識卡庫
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

    // 3. 開啟知識卡庫視覺編輯器
    register('knowledgeCards.openDeck', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context, promptTitle: '開啟知識卡庫' });
      if (!uri) return;
      await context.workspaceState.update(LAST_USED_DECK_KEY, uri.toString());
      await deckEditorProvider.openDeckInEditor(uri, { tab: 'studio' });
    }),

    // 4. 切換為視覺編輯器 / 純文字 JSON 檢視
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

    // 5. 編輯知識卡庫名稱與說明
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

    // 6. 移動知識卡庫位置 (.kcards 檔案搬移／重新命名路徑)
    register('knowledgeCards.moveDeck', async (arg) => {
      const sourceUri = await resolveTargetDeckUri(arg, { context, promptTitle: '選擇要移動位置的知識卡庫' });
      if (!sourceUri) return;

      const folders = vscode.workspace.workspaceFolders;
      /** @type {vscode.Uri | undefined} */
      let targetUri;

      if (folders && folders.length > 0) {
        const wsFolder = vscode.workspace.getWorkspaceFolder(sourceUri) ?? folders[0];
        const currentRel = path.relative(wsFolder.uri.fsPath, sourceUri.fsPath).replace(/\\/g, '/');

        const newRelInput = await vscode.window.showInputBox({
          title: '移動知識卡庫至新位置 (.kcards)',
          prompt: `輸入相對於「${wsFolder.name}」的新資料夾與檔名路徑（若資料夾不存在將自動建立）`,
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
        targetUri = vscode.Uri.joinPath(wsFolder.uri, ...parts);
      } else {
        targetUri = await vscode.window.showSaveDialog({
          title: '選擇知識卡庫移動後的新位置',
          defaultUri: sourceUri,
          filters: { '知識卡庫 (Knowledge Cards)': ['kcards'] },
        });
      }

      if (!targetUri || targetUri.toString() === sourceUri.toString()) {
        return;
      }

      try {
        await moveDeckFile(sourceUri, targetUri);
        await context.workspaceState.update(LAST_USED_DECK_KEY, targetUri.toString());
        treeProvider.scheduleRefresh();
        await deckEditorProvider.broadcastSharedRefresh();
        vscode.window.showInformationMessage(
          `已將知識卡庫移動至「${vscode.workspace.asRelativePath(targetUri)}」。`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        vscode.window.showErrorMessage(`移動知識卡庫失敗：${msg}`);
      }
    }),

    // 7. 刪除知識卡庫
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

    // 8. 新增知識卡（命令列或側邊欄觸發）
    register('knowledgeCards.addCard', async (arg) => {
      const deckUri = await resolveTargetDeckUri(arg, {
        context,
        promptTitle: '選擇要新增知識卡的目標卡庫',
        allowCreate: true,
      });
      if (!deckUri) return;

      const title = await vscode.window.showInputBox({
        title: '新增知識卡 — 標題',
        prompt: '請輸入知識卡標題',
        placeHolder: '例如：Binary Search 邊界條件整理',
        validateInput: (v) => (!v || !v.trim() ? '知識卡標題不可為空白' : null),
      });
      if (!title) return;

      const content = await vscode.window.showInputBox({
        title: '新增知識卡 — 內文摘要（開啟後可在編輯器撰寫完整多行 Markdown）',
        prompt: '輸入初步筆記內容，或直接按 Enter 進入視覺編輯器撰寫完整內容',
        placeHolder: '輸入筆記重點…',
      });
      if (content === undefined) return;

      const tags = await vscode.window.showInputBox({
        title: '新增知識卡 — 標籤（選填，逗號分隔）',
        placeHolder: '演算法, 二分搜尋',
      });
      if (tags === undefined) return;

      const card = await mutateDeckAtUri(deckUri, (deck) => {
        const added = addCardToDeck(deck, { title, content, tags });
        return { deck: added.deck, result: added.card };
      });

      await context.workspaceState.update(LAST_USED_DECK_KEY, deckUri.toString());
      treeProvider.scheduleRefresh();
      await deckEditorProvider.openDeckInEditor(deckUri, { cardId: card.id, tab: 'studio' });
    }),

    // 9. 學習過程快速摘錄：從目前編輯器選取文字建立知識卡 (Ctrl+Alt+K)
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

      const relDocPath = vscode.workspace.asRelativePath(editor.document.uri, false);
      const startLine = editor.selection.start.line + 1;
      const endLine = editor.selection.end.line + 1;
      const sourceRef = startLine === endLine
        ? `${relDocPath}:${startLine}`
        : `${relDocPath}:${startLine}-${endLine}`;

      const langId = editor.document.languageId;
      const isProse = langId === 'markdown' || langId === 'plaintext';
      const formattedContent = isProse
        ? selectedText
        : `\`\`\`${langId}\n${selectedText}\n\`\`\``;

      const firstLineSuggestion = selectedText
        .split(/\r?\n/)[0]
        .replace(/^[#/*\-\s]+/, '')
        .trim()
        .slice(0, 60);

      const deckUri = await resolveTargetDeckUri(undefined, {
        context,
        promptTitle: '選擇要存入此學習摘錄的知識卡庫',
        allowCreate: true,
      });
      if (!deckUri) return;

      const title = await vscode.window.showInputBox({
        title: '建立學習摘錄知識卡 — 標題',
        prompt: `來源：${sourceRef}`,
        value: firstLineSuggestion || `${path.basename(editor.document.fileName)} 學習筆記`,
        validateInput: (v) => (!v || !v.trim() ? '請輸入知識卡標題' : null),
      });
      if (!title) return;

      const noteComment = await vscode.window.showInputBox({
        title: '補充學習心得或說明（選填）',
        prompt: '可補充這段內容的重點解釋，會一併寫入知識卡內文上方',
        placeHolder: '例如：注意這裡的閉包變數生命週期…',
      });
      if (noteComment === undefined) return;

      const finalContent = noteComment.trim()
        ? `${noteComment.trim()}\n\n${formattedContent}`
        : formattedContent;

      const defaultTag = !isProse && langId ? langId : '';
      const card = await mutateDeckAtUri(deckUri, (deck) => {
        const added = addCardToDeck(deck, {
          title,
          content: finalContent,
          tags: defaultTag ? [defaultTag] : [],
          source: sourceRef,
        });
        return { deck: added.deck, result: added.card };
      });

      await context.workspaceState.update(LAST_USED_DECK_KEY, deckUri.toString());
      treeProvider.scheduleRefresh();
      await deckEditorProvider.broadcastSharedRefresh();

      const action = await vscode.window.showInformationMessage(
        `已將學習摘錄《${card.title}》存入知識卡庫！`,
        '開啟知識卡編輯',
      );
      if (action === '開啟知識卡編輯') {
        await deckEditorProvider.openDeckInEditor(deckUri, { cardId: card.id, tab: 'studio' });
      }
    }),

    // 10. 開啟並聚焦特定知識卡
    register('knowledgeCards.openCard', async (arg) => {
      if (arg instanceof CardTreeItem) {
        await deckEditorProvider.openDeckInEditor(arg.deckUri, {
          cardId: arg.card.id,
          tab: 'studio',
        });
        return;
      }
      if (arg && typeof arg === 'object' && arg.deckUri && arg.cardId) {
        const uri = arg.deckUri instanceof vscode.Uri ? arg.deckUri : vscode.Uri.parse(String(arg.deckUri));
        await deckEditorProvider.openDeckInEditor(uri, {
          cardId: String(arg.cardId),
          tab: 'studio',
        });
      }
    }),

    // 11. 從側邊欄移動單張知識卡至其他卡庫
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
        label: '$(new-file) ＋ 建立新知識卡庫並移入…',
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

    // 12. 從側邊欄刪除單張知識卡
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

    // 13. 開啟全局 AI 知識卡檢索與問答中心
    register('knowledgeCards.openAiQa', async (arg) => {
      const maybeUri = arg instanceof vscode.Uri
        ? arg
        : (arg instanceof DeckTreeItem ? arg.uri : undefined);
      await aiQaManager.open(maybeUri);
    }),

    // 14. 在特定知識卡庫內直接切換至 AI 問答分頁
    register('knowledgeCards.askDeckAi', async (arg) => {
      const uri = await resolveTargetDeckUri(arg, { context, promptTitle: '選擇要進行 AI 問答的知識卡庫' });
      if (!uri) return;
      await deckEditorProvider.openDeckInEditor(uri, { tab: 'qa' });
    }),

    // 15. 設定 AI 大模型與 API 金鑰
    register('knowledgeCards.configureAi', async () => {
      await configureAiInteractive(context);
      await deckEditorProvider.broadcastSharedRefresh();
      await aiQaManager.syncState();
    }),

    // 16. 重新整理知識卡庫清單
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
