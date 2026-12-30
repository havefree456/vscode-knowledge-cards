// @ts-check
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const vscode = require('vscode');
const {
  KCARDS_EXT,
  parseDeckJson,
  serializeDeck,
  createEmptyDeck,
} = require('./deckModel');
const { normalizeLang, t } = require('../media/i18n');
const {
  readResilientSetting,
  writeResilientSetting,
} = require('./settingsStore');

/** @typedef {import('./deckModel').KnowledgeDeck} KnowledgeDeck */

const DEFAULT_STORAGE_FOLDER = 'knowledge-cards';

/**
 * 取得目前插件設定語言（預設 'en'，可切換 'zh-TW'）
 * @returns {'en' | 'zh-TW'}
 */
function getUiLanguage() {
  const raw = readResilientSetting(vscode, 'knowledgeCards', 'language', 'en');
  return normalizeLang(raw);
}

/**
 * 安全儲存插件介面語言（若環境無法寫入 User Settings 則自動退回 globalState）
 * @param {string} nextLanguage
 * @returns {Promise<'en' | 'zh-TW'>}
 */
async function setUiLanguage(nextLanguage) {
  const normalized = normalizeLang(nextLanguage);
  await writeResilientSetting(vscode, 'knowledgeCards', 'language', normalized);
  return normalized;
}

/**
 * @typedef {object} WorkspaceDeckRecord
 * @property {vscode.Uri} uri
 * @property {string} relativePath
 * @property {KnowledgeDeck} deck
 * @property {string | null} parseError
 * @property {boolean} inManagedFolder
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
 * 解析目前統一管理知識卡庫的存放資料夾 URI 與顯示路徑
 * - 預設為工作區根目錄下的 `knowledge-cards`（若未開啟工作區則為使用者家目錄下的 `~/knowledge-cards`）
 * - 支援相對路徑（相對於第一個工作區根目錄）與絕對路徑（跨專案共用同一個卡庫資料夾）
 * @returns {{ uri: vscode.Uri, rawSetting: string, displayPath: string, isWorkspaceRelative: boolean }}
 */
function resolveStorageFolder() {
  const hasWorkspace = Boolean(vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0);
  const rawCfg = readResilientSetting(
    vscode,
    'knowledgeCards',
    'storageFolder',
    DEFAULT_STORAGE_FOLDER,
    { useWorkspaceMemento: hasWorkspace },
  );
  const raw = (rawCfg || '').trim() || DEFAULT_STORAGE_FOLDER;
  const folders = vscode.workspace.workspaceFolders;

  if (path.isAbsolute(raw)) {
    const uri = vscode.Uri.file(path.normalize(raw));
    let displayPath = uri.fsPath;
    let isWorkspaceRelative = false;
    if (folders && folders.length > 0) {
      const wsRoot = folders[0].uri.fsPath;
      const rel = path.relative(wsRoot, uri.fsPath);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        displayPath = rel.replace(/\\/g, '/');
        isWorkspaceRelative = true;
      }
    }
    return { uri, rawSetting: raw, displayPath, isWorkspaceRelative };
  }

  const normalizedRel = raw.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || DEFAULT_STORAGE_FOLDER;
  if (folders && folders.length > 0) {
    const segments = normalizedRel.split('/').filter(Boolean);
    const uri = vscode.Uri.joinPath(folders[0].uri, ...segments);
    return {
      uri,
      rawSetting: normalizedRel,
      displayPath: normalizedRel,
      isWorkspaceRelative: true,
    };
  }

  const homeUri = vscode.Uri.file(path.join(os.homedir(), ...normalizedRel.split('/').filter(Boolean)));
  return {
    uri: homeUri,
    rawSetting: normalizedRel,
    displayPath: homeUri.fsPath,
    isWorkspaceRelative: false,
  };
}

/**
 * 確保統一存放資料夾已建立
 * @returns {Promise<vscode.Uri>}
 */
async function ensureStorageFolderExists() {
  const { uri } = resolveStorageFolder();
  await vscode.workspace.fs.createDirectory(uri);
  return uri;
}

/**
 * 判斷檔案是否位於指定資料夾底下
 * @param {string} childFsPath
 * @param {string} parentFsPath
 * @returns {boolean}
 */
function isPathInside(childFsPath, parentFsPath) {
  const rel = path.relative(parentFsPath, childFsPath);
  if (!rel) return false;
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 遞迴掃描本機資料夾內的所有 .kcards 檔案（即使該資料夾在工作區外部也能正常掃描）
 * @param {string} rootDir
 * @returns {Promise<vscode.Uri[]>}
 */
async function scanLocalDirForKcards(rootDir) {
  /** @type {vscode.Uri[]} */
  const results = [];
  const skipDirs = new Set(['node_modules', '.git', 'dist', 'out']);

  /**
   * @param {string} dir
   */
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) {
          await walk(full);
        }
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(KCARDS_EXT)) {
        results.push(vscode.Uri.file(full));
      }
    }
  }

  await walk(rootDir);
  return results;
}

/**
 * 搜尋統一存放資料夾內的所有 .kcards 檔案（並納入目前已開啟的 .kcards 文件）
 * @returns {Promise<vscode.Uri[]>}
 */
async function findWorkspaceDeckUris() {
  /** @type {Map<string, vscode.Uri>} */
  const map = new Map();
  const storage = resolveStorageFolder();

  if (storage.uri.scheme === 'file') {
    const managedFiles = await scanLocalDirForKcards(storage.uri.fsPath);
    for (const uri of managedFiles) {
      map.set(uri.toString(), uri);
    }
  } else if (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders.length > 0) {
    const pattern = new vscode.RelativePattern(storage.uri, `**/*${KCARDS_EXT}`);
    const found = await vscode.workspace.findFiles(pattern, '{**/node_modules/**,**/.git/**}');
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
 * 計算卡庫相對於統一存放資料夾（或工作區）的顯示路徑
 * @param {vscode.Uri} uri
 * @returns {{ relativePath: string, inManagedFolder: boolean }}
 */
function describeDeckPath(uri) {
  const storage = resolveStorageFolder();
  if (uri.scheme === 'file' && storage.uri.scheme === 'file') {
    if (isPathInside(uri.fsPath, storage.uri.fsPath)) {
      const relToStorage = path.relative(storage.uri.fsPath, uri.fsPath).replace(/\\/g, '/');
      return { relativePath: relToStorage, inManagedFolder: true };
    }
  }
  return {
    relativePath: vscode.workspace.asRelativePath(uri, false),
    inManagedFolder: false,
  };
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
  const { relativePath, inManagedFolder } = describeDeckPath(uri);
  try {
    const raw = await readRawDeckText(uri);
    const deck = parseDeckJson(raw, fallbackName);
    return { uri, relativePath, deck, parseError: null, inManagedFolder };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      uri,
      relativePath,
      deck: createEmptyDeck({ name: fallbackName }),
      parseError: message,
      inManagedFolder,
    };
  }
}

/**
 * 讀取統一管理資料夾（及已開啟）的所有知識卡庫紀錄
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

/**
 * 更新統一存放資料夾設定，並可選擇將舊資料夾內的 .kcards 一併搬移過去
 * @param {string} newFolderSetting
 */
async function updateStorageFolderSetting(newFolderSetting) {
  const oldStorage = resolveStorageFolder();
  const oldFiles = oldStorage.uri.scheme === 'file'
    ? await scanLocalDirForKcards(oldStorage.uri.fsPath)
    : [];

  await writeResilientSetting(vscode, 'knowledgeCards', 'storageFolder', newFolderSetting, {
    preferWorkspace: true,
  });

  const nextStorage = resolveStorageFolder();
  await vscode.workspace.fs.createDirectory(nextStorage.uri);

  if (
    oldFiles.length > 0 &&
    oldStorage.uri.fsPath.toLowerCase() !== nextStorage.uri.fsPath.toLowerCase() &&
    !isPathInside(nextStorage.uri.fsPath, oldStorage.uri.fsPath)
  ) {
    const lang = getUiLanguage();
    const yesBtn = t(lang, 'migrateYes');
    const noBtn = t(lang, 'migrateNo');
    const choice = await vscode.window.showInformationMessage(
      t(lang, 'migratePrompt', oldFiles.length, oldStorage.displayPath, nextStorage.displayPath),
      { modal: true },
      yesBtn,
      noBtn,
    );
    if (choice === yesBtn) {
      let movedCount = 0;
      for (const oldUri of oldFiles) {
        const rel = path.relative(oldStorage.uri.fsPath, oldUri.fsPath).replace(/\\/g, '/');
        const destUri = vscode.Uri.joinPath(nextStorage.uri, ...rel.split('/').filter(Boolean));
        try {
          await moveDeckFile(oldUri, destUri);
          movedCount += 1;
        } catch {
          // 目標已有同名檔案時保留原檔避免覆蓋
        }
      }
      vscode.window.showInformationMessage(t(lang, 'migratedInfo', movedCount, nextStorage.displayPath));
    }
  }

  return nextStorage;
}

module.exports = {
  DEFAULT_STORAGE_FOLDER,
  getUiLanguage,
  setUiLanguage,
  deckNameFromUri,
  isAutoSaveEnabled,
  resolveStorageFolder,
  ensureStorageFolderExists,
  isPathInside,
  scanLocalDirForKcards,
  describeDeckPath,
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
  updateStorageFolderSetting,
};
