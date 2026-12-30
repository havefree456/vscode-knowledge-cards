// @ts-check
'use strict';

const path = require('path');
const vscode = require('vscode');
const {
  KCARDS_EXT,
  parseDeckJson,
  serializeDeck,
  createEmptyDeck,
} = require('./deckModel');

/** @typedef {import('./deckModel').KnowledgeDeck} KnowledgeDeck */

/**
 * @typedef {object} WorkspaceDeckRecord
 * @property {vscode.Uri} uri
 * @property {string} relativePath
 * @property {KnowledgeDeck} deck
 * @property {string | null} parseError
 */

/**
 * 由檔案路徑推導預設卡庫名稱
 * @param {vscode.Uri} uri
 * @returns {string}
 */
function deckNameFromUri(uri) {
  const base = path.basename(uri.fsPath || uri.path);
  if (base.toLowerCase().endsWith(KCARDS_EXT)) {
    return base.slice(0, -KCARDS_EXT.length) || '知識卡庫';
  }
  return base || '知識卡庫';
}

/**
 * 檢查是否開啟自動儲存設定
 * @returns {boolean}
 */
function isAutoSaveEnabled() {
  return vscode.workspace.getConfiguration('knowledgeCards').get('autoSave', true);
}

/**
 * 搜尋目前工作區及已開啟文件中的所有 .kcards 檔案
 * @returns {Promise<vscode.Uri[]>}
 */
async function findWorkspaceDeckUris() {
  /** @type {Map<string, vscode.Uri>} */
  const map = new Map();

  if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
    const found = await vscode.workspace.findFiles(
      `**/*${KCARDS_EXT}`,
      '{**/node_modules/**,**/.git/**,**/dist/**,**/out/**}',
    );
    for (const uri of found) {
      map.set(uri.toString(), uri);
    }
  }

  for (const doc of vscode.workspace.textDocuments) {
    if (
      !doc.isClosed &&
      (doc.uri.scheme === 'file' || doc.uri.scheme === 'vscode-remote') &&
      doc.uri.path.toLowerCase().endsWith(KCARDS_EXT)
    ) {
      map.set(doc.uri.toString(), doc.uri);
    }
  }

  return Array.from(map.values()).sort((a, b) => a.fsPath.localeCompare(b.fsPath, 'zh-Hant'));
}

/**
 * 讀取指定 URI 的 .kcards 原始文字（優先讀取已開啟的 TextDocument 以包含未存檔變更）
 * @param {vscode.Uri} uri
 * @returns {Promise<string>}
 */
async function readRawDeckText(uri) {
  const openDoc = vscode.workspace.textDocuments.find(
    (d) => !d.isClosed && d.uri.toString() === uri.toString(),
  );
  if (openDoc) {
    return openDoc.getText();
  }
  const bytes = await vscode.workspace.fs.readFile(uri);
  return Buffer.from(bytes).toString('utf8');
}

/**
 * 讀取並解析單一知識卡庫
 * @param {vscode.Uri} uri
 * @returns {Promise<WorkspaceDeckRecord>}
 */
async function readDeckRecord(uri) {
  const fallbackName = deckNameFromUri(uri);
  const relativePath = vscode.workspace.asRelativePath(uri, false);
  try {
    const raw = await readRawDeckText(uri);
    const deck = parseDeckJson(raw, fallbackName);
    return { uri, relativePath, deck, parseError: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      uri,
      relativePath,
      deck: createEmptyDeck({ name: fallbackName }),
      parseError: message,
    };
  }
}

/**
 * 讀取工作區所有知識卡庫紀錄
 * @returns {Promise<WorkspaceDeckRecord[]>}
 */
async function loadAllWorkspaceDecks() {
  const uris = await findWorkspaceDeckUris();
  return Promise.all(uris.map((uri) => readDeckRecord(uri)));
}

/**
 * 將 TextDocument 整份內容替換為新的序列化字串（支援 VS Code Undo/Redo）
 * @param {vscode.TextDocument} document
 * @param {KnowledgeDeck} deck
 * @param {{ autoSave?: boolean }} [options]
 * @returns {Promise<boolean>}
 */
async function writeDeckToDocument(document, deck, options = {}) {
  const nextText = serializeDeck(deck);
  if (document.getText() === nextText) {
    return true;
  }

  const fullRange = new vscode.Range(
    document.positionAt(0),
    document.positionAt(document.getText().length),
  );
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, fullRange, nextText);
  const applied = await vscode.workspace.applyEdit(edit);

  const shouldSave = options.autoSave ?? isAutoSaveEnabled();
  if (applied && shouldSave && !document.isUntitled) {
    await document.save();
  }
  return applied;
}

/**
 * 將知識卡庫寫入指定 URI（若已開啟為 TextDocument 則透過 WorkspaceEdit 同步）
 * @param {vscode.Uri} uri
 * @param {KnowledgeDeck} deck
 * @param {{ autoSave?: boolean }} [options]
 * @returns {Promise<void>}
 */
async function writeDeckToUri(uri, deck, options = {}) {
  const openDoc = vscode.workspace.textDocuments.find(
    (d) => !d.isClosed && d.uri.toString() === uri.toString(),
  );
  if (openDoc) {
    await writeDeckToDocument(openDoc, deck, options);
    return;
  }
  const nextText = serializeDeck(deck);
  await vscode.workspace.fs.writeFile(uri, Buffer.from(nextText, 'utf8'));
}

/**
 * 對指定 URI 的知識卡庫執行讀取—修改—寫回
 * @template T
 * @param {vscode.Uri} uri
 * @param {(deck: KnowledgeDeck) => { deck: KnowledgeDeck, result: T }} mutator
 * @param {{ autoSave?: boolean }} [options]
 * @returns {Promise<T>}
 */
async function mutateDeckAtUri(uri, mutator, options = {}) {
  const raw = await readRawDeckText(uri);
  const current = parseDeckJson(raw, deckNameFromUri(uri));
  const { deck: updatedDeck, result } = mutator(current);
  await writeDeckToUri(uri, updatedDeck, options);
  return result;
}

/**
 * 建立新的 .kcards 檔案並寫入初始資料
 * @param {vscode.Uri} targetUri
 * @param {KnowledgeDeck} deck
 * @returns {Promise<void>}
 */
async function createDeckFile(targetUri, deck) {
  const dirUri = vscode.Uri.joinPath(targetUri, '..');
  try {
    await vscode.workspace.fs.createDirectory(dirUri);
  } catch {
    // 根目錄已存在時忽略
  }
  const content = serializeDeck(deck);
  await vscode.workspace.fs.writeFile(targetUri, Buffer.from(content, 'utf8'));
}

/**
 * 移動（或重新命名路徑）知識卡庫檔案，讓已開啟的分頁自動追蹤新路徑
 * @param {vscode.Uri} sourceUri
 * @param {vscode.Uri} targetUri
 * @returns {Promise<void>}
 */
async function moveDeckFile(sourceUri, targetUri) {
  const targetDir = vscode.Uri.joinPath(targetUri, '..');
  try {
    await vscode.workspace.fs.createDirectory(targetDir);
  } catch {
    // 忽略已存在目錄
  }

  const edit = new vscode.WorkspaceEdit();
  edit.renameFile(sourceUri, targetUri, { overwrite: false });
  const ok = await vscode.workspace.applyEdit(edit);
  if (!ok) {
    await vscode.workspace.fs.rename(sourceUri, targetUri, { overwrite: false });
  }
}

/**
 * 刪除知識卡庫檔案（優先移至資源回收桶）
 * @param {vscode.Uri} uri
 * @returns {Promise<void>}
 */
async function deleteDeckFile(uri) {
  try {
    await vscode.workspace.fs.delete(uri, { recursive: false, useTrash: true });
  } catch {
    await vscode.workspace.fs.delete(uri, { recursive: false, useTrash: false });
  }
}

module.exports = {
  deckNameFromUri,
  isAutoSaveEnabled,
  findWorkspaceDeckUris,
  readRawDeckText,
  readDeckRecord,
  loadAllWorkspaceDecks,
  writeDeckToDocument,
  writeDeckToUri,
  mutateDeckAtUri,
  createDeckFile,
  moveDeckFile,
  deleteDeckFile,
};
