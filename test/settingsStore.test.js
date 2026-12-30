// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  bindSettingsContext,
  readResilientSetting,
  writeResilientSetting,
  syncOverrideOnExternalConfigChange,
  _resetMemoryOverridesForTest,
} = require('../src/settingsStore');

function createMockMemento() {
  /** @type {Map<string, any>} */
  const data = new Map();
  return {
    data,
    /** @param {string} k @param {any} [def] */
    get(k, def) {
      return data.has(k) ? data.get(k) : def;
    },
    /** @param {string} k @param {any} v */
    async update(k, v) {
      if (v === undefined) data.delete(k);
      else data.set(k, v);
    },
  };
}

test('當 VS Code 拋出 not a registered configuration 時，自動無縫退回 globalState 持久化且不污染工作區設定或拋錯', async () => {
  _resetMemoryOverridesForTest();
  const globalState = createMockMemento();
  const workspaceState = createMockMemento();
  const mockContext = /** @type {any} */ ({ globalState, workspaceState });
  bindSettingsContext(mockContext);

  /** @type {Array<{ section: string, key: string, value: any, target: number }>} */
  const attemptedWrites = [];

  const mockVscode = /** @type {any} */ ({
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: '/workspace/demo' } }],
      /** @param {string} section */
      getConfiguration(section) {
        return {
          /** @param {string} _key @param {any} def */
          get(_key, def) {
            return def;
          },
          inspect() {
            return { defaultValue: true };
          },
          /** @param {string} key @param {any} value @param {number} target */
          async update(key, value, target) {
            attemptedWrites.push({ section, key, value, target });
            throw new Error(
              `Unable to write to User Settings because ${section}.${key} is not a registered configuration.`,
            );
          },
        };
      },
    },
  });

  // 初始預設為 true
  assert.equal(
    readResilientSetting(mockVscode, 'knowledgeCards.chineseIme', 'enabled', true),
    true,
  );

  // 切換關閉內建中文輸入法 -> 不應拋出例外，且僅嘗試 Global（不污染工作區 .vscode/settings.json）
  const res = await writeResilientSetting(
    mockVscode,
    'knowledgeCards.chineseIme',
    'enabled',
    false,
  );
  assert.equal(res.target, 'memento');
  assert.equal(attemptedWrites.length, 1);
  assert.equal(attemptedWrites[0].target, 1);

  // 立即讀取應為 false
  assert.equal(
    readResilientSetting(mockVscode, 'knowledgeCards.chineseIme', 'enabled', false),
    false,
  );

  // 模擬重啟 Extension Host（清除記憶體快取但保留 globalState）-> 仍應維持 false
  _resetMemoryOverridesForTest();
  bindSettingsContext(mockContext);
  assert.equal(
    readResilientSetting(mockVscode, 'knowledgeCards.chineseIme', 'enabled', true),
    false,
  );
});

test('當設定已正常註冊於 VS Code 時，優先寫入 settings.json 並自動清除舊的 Memento 退回覆寫', async () => {
  _resetMemoryOverridesForTest();
  const globalState = createMockMemento();
  await globalState.update('knowledgeCards.fallbackCfg.knowledgeCards.chineseIme.enabled', {
    active: true,
    value: false,
  });
  const mockContext = /** @type {any} */ ({ globalState, workspaceState: createMockMemento() });
  bindSettingsContext(mockContext);

  /** @type {Map<string, any>} */
  const persistedSettings = new Map();

  const mockVscode = /** @type {any} */ ({
    ConfigurationTarget: { Global: 1, Workspace: 2, WorkspaceFolder: 3 },
    workspace: {
      workspaceFolders: [],
      /** @param {string} section */
      getConfiguration(section) {
        return {
          /** @param {string} key @param {any} def */
          get(key, def) {
            const full = `${section}.${key}`;
            return persistedSettings.has(full) ? persistedSettings.get(full) : def;
          },
          /** @param {string} key */
          inspect(key) {
            const full = `${section}.${key}`;
            return {
              defaultValue: true,
              globalValue: persistedSettings.get(full),
            };
          },
          /** @param {string} key @param {any} value */
          async update(key, value) {
            persistedSettings.set(`${section}.${key}`, value);
          },
        };
      },
    },
  });

  // 重新開啟輸入法 -> 寫入 Global 成功，且清除 globalState 中的 fallback 紀錄
  const res = await writeResilientSetting(
    mockVscode,
    'knowledgeCards.chineseIme',
    'enabled',
    true,
  );
  assert.equal(res.target, 'global');
  assert.equal(
    globalState.get('knowledgeCards.fallbackCfg.knowledgeCards.chineseIme.enabled'),
    undefined,
  );
  assert.equal(
    readResilientSetting(mockVscode, 'knowledgeCards.chineseIme', 'enabled', true),
    true,
  );

  // 若先前處於 fallback 狀態，但使用者手動編輯了 settings.json 觸發 syncOverrideOnExternalConfigChange
  await globalState.update('knowledgeCards.fallbackCfg.knowledgeCards.language', {
    active: true,
    value: 'en',
  });
  persistedSettings.set('knowledgeCards.language', 'zh-TW');
  await syncOverrideOnExternalConfigChange(mockVscode, 'knowledgeCards', 'language');
  assert.equal(
    readResilientSetting(mockVscode, 'knowledgeCards', 'language', 'en'),
    'zh-TW',
  );
});
