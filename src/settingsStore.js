// @ts-check
'use strict';

/**
 * 具備容錯退回機制的擴充套件設定存取層：
 * - 在 Remote-SSH（僅遠端主機安裝 VSIX 而本機 UI 未註冊設定）、熱更新 VSIX 尚未重新載入視窗，
 *   或受限環境無法寫入 User Settings 時，`WorkspaceConfiguration.update(..., Global)` 會拋出
 *   `Unable to write to User Settings because <key> is not a registered configuration`。
 * - 此模組會依序嘗試寫入 VS Code 設定（Global / Workspace），若均失敗則自動無縫退回至
 *   `ExtensionContext.globalState`（或 `workspaceState`）持久化保存，確保切換功能即時生效且不跳出錯誤。
 */

/** @type {import('vscode').ExtensionContext | null} */
let boundContext = null;

/** @type {Map<string, any>} */
const memoryOverrides = new Map();

const MEMENTO_PREFIX = 'knowledgeCards.fallbackCfg.';

/**
 * 於 activate(context) 時綁定 ExtensionContext
 * @param {import('vscode').ExtensionContext} context
 */
function bindSettingsContext(context) {
  boundContext = context;
}

/**
 * @param {string} section
 * @param {string} key
 * @returns {string}
 */
function makeFullKey(section, key) {
  return section ? `${section}.${key}` : key;
}

/**
 * 讀取設定值（若先前因設定未註冊而啟用了 Memento 退回覆寫，優先回傳覆寫值）
 * @template T
 * @param {typeof import('vscode')} vscodeApi
 * @param {string} section
 * @param {string} key
 * @param {T} defaultValue
 * @param {{ context?: import('vscode').ExtensionContext | null, useWorkspaceMemento?: boolean }} [opts]
 * @returns {T}
 */
function readResilientSetting(vscodeApi, section, key, defaultValue, opts = {}) {
  const fullKey = makeFullKey(section, key);
  if (memoryOverrides.has(fullKey)) {
    return memoryOverrides.get(fullKey);
  }

  const ctx = opts.context !== undefined ? opts.context : boundContext;
  const store = opts.useWorkspaceMemento && ctx?.workspaceState ? ctx.workspaceState : ctx?.globalState;
  const saved = store ? /** @type {{ active?: boolean, value?: T } | undefined} */ (store.get(MEMENTO_PREFIX + fullKey)) : undefined;
  if (saved && typeof saved === 'object' && saved.active && saved.value !== undefined) {
    return saved.value;
  }

  const cfg = vscodeApi.workspace.getConfiguration(section);
  return cfg.get(key, defaultValue);
}

/**
 * 當使用者手動於 settings.json 修改了某項設定時，清除該設定的退回覆寫以恢復由 settings.json 主導
 * @param {typeof import('vscode')} vscodeApi
 * @param {string} section
 * @param {string} key
 * @param {{ context?: import('vscode').ExtensionContext | null, useWorkspaceMemento?: boolean }} [opts]
 */
async function syncOverrideOnExternalConfigChange(vscodeApi, section, key, opts = {}) {
  const fullKey = makeFullKey(section, key);
  const cfg = vscodeApi.workspace.getConfiguration(section);
  const inspected = typeof cfg.inspect === 'function' ? cfg.inspect(key) : undefined;
  const hasExplicitConfig = Boolean(
    inspected &&
      (inspected.workspaceFolderValue !== undefined ||
        inspected.workspaceValue !== undefined ||
        inspected.globalValue !== undefined),
  );

  if (hasExplicitConfig) {
    memoryOverrides.delete(fullKey);
    const ctx = opts.context !== undefined ? opts.context : boundContext;
    const store = opts.useWorkspaceMemento && ctx?.workspaceState ? ctx.workspaceState : ctx?.globalState;
    if (store) {
      await store.update(MEMENTO_PREFIX + fullKey, undefined);
    }
  }
}

/**
 * 安全寫入設定值：優先寫入 VS Code 設定檔；若因未註冊或權限受限失敗，自動退回至 Memento 持久化，絕不拋出例外
 * @template T
 * @param {typeof import('vscode')} vscodeApi
 * @param {string} section
 * @param {string} key
 * @param {T} value
 * @param {{ preferWorkspace?: boolean, context?: import('vscode').ExtensionContext | null }} [opts]
 * @returns {Promise<{ target: 'global' | 'workspace' | 'memento' | 'memory' }>}
 */
async function writeResilientSetting(vscodeApi, section, key, value, opts = {}) {
  const fullKey = makeFullKey(section, key);
  const ctx = opts.context !== undefined ? opts.context : boundContext;
  const hasWorkspace = Boolean(vscodeApi.workspace.workspaceFolders && vscodeApi.workspace.workspaceFolders.length > 0);
  const cfg = vscodeApi.workspace.getConfiguration(section);

  /** @type {Array<{ label: 'global' | 'workspace', target: import('vscode').ConfigurationTarget }>} */
  const candidates = [];
  if (opts.preferWorkspace && hasWorkspace) {
    candidates.push(
      { label: 'workspace', target: vscodeApi.ConfigurationTarget.Workspace },
      { label: 'global', target: vscodeApi.ConfigurationTarget.Global },
    );
  } else {
    // 個人偏好設定（如 chineseIme.enabled、language）僅嘗試寫入 Global，避免污染使用者 Git 專案的 .vscode/settings.json
    candidates.push({ label: 'global', target: vscodeApi.ConfigurationTarget.Global });
  }

  for (const candidate of candidates) {
    try {
      await cfg.update(key, value, candidate.target);
      memoryOverrides.delete(fullKey);
      const store = opts.preferWorkspace && hasWorkspace && ctx?.workspaceState ? ctx.workspaceState : ctx?.globalState;
      if (store) {
        await store.update(MEMENTO_PREFIX + fullKey, undefined);
      }
      return { target: candidate.label };
    } catch {
      // 嘗試下一個目標或退回 Memento
    }
  }

  memoryOverrides.set(fullKey, value);
  const fallbackStore = opts.preferWorkspace && hasWorkspace && ctx?.workspaceState ? ctx.workspaceState : ctx?.globalState;
  if (fallbackStore) {
    await fallbackStore.update(MEMENTO_PREFIX + fullKey, { active: true, value });
    return { target: 'memento' };
  }
  return { target: 'memory' };
}

/**
 * 僅供單元測試重置內部記憶體快取
 */
function _resetMemoryOverridesForTest() {
  memoryOverrides.clear();
  boundContext = null;
}

module.exports = {
  bindSettingsContext,
  readResilientSetting,
  writeResilientSetting,
  syncOverrideOnExternalConfigChange,
  _resetMemoryOverridesForTest,
};
