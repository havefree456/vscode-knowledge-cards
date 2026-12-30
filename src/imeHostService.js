// @ts-check
'use strict';

const fs = require('fs');
const path = require('path');
const vscode = require('vscode');
const {
  readResilientSetting,
  writeResilientSetting,
} = require('./settingsStore');

const IME_STATE_KEY = 'knowledgeCards.imeState';
const IME_USER_KEY = 'knowledgeCards.imeUserModel';

/** @type {Record<string, string[]>} */
const SCHEME_FILES = {
  zhuyin: ['bopomofo.txt', 'big5.txt'],
  pinyin: ['bopomofo.txt', 'pinyin.json', 'big5.txt'],
  cangjie: ['cangjie.txt', 'big5.txt'],
};

class ImeHostService {
  /**
   * @param {vscode.ExtensionContext} context
   */
  constructor(context) {
    this.context = context;
    this.dataDir = context.asAbsolutePath('data');
    /** @type {Map<string, Promise<string>>} */
    this.fileCache = new Map();
  }

  /**
   * 讀取單一詞庫檔案並快取於 Extension Host 記憶體
   * @param {string} name
   * @returns {Promise<string>}
   */
  readDictFile(name) {
    let p = this.fileCache.get(name);
    if (!p) {
      const fullPath = path.join(this.dataDir, name);
      p = fs.promises.readFile(fullPath, 'utf8').catch((err) => {
        this.fileCache.delete(name);
        throw err;
      });
      this.fileCache.set(name, p);
    }
    return p;
  }

  /**
   * 讀取目前是否啟用內建中文輸入法（支援 Memento 容錯退回）
   * @returns {boolean}
   */
  isEnabled() {
    return Boolean(
      readResilientSetting(vscode, 'knowledgeCards.chineseIme', 'enabled', true, {
        context: this.context,
      }),
    );
  }

  /**
   * 取得要同步給 Webview 的中文輸入法設定與學習紀錄
   */
  getWebviewBootstrapPayload() {
    const cfg = vscode.workspace.getConfiguration('knowledgeCards.chineseIme');
    const enabled = this.isEnabled();
    const defaultScheme = cfg.get('defaultScheme', 'zhuyin');
    const shiftToggle = cfg.get('shiftToggle', 'single');
    const chinesePunct = cfg.get('fullWidthPunctuation', false);
    const shiftEnglish = cfg.get('shiftLetterEnglish', true);

    const savedState = this.context.globalState.get(IME_STATE_KEY);
    const state = savedState && typeof savedState === 'object'
      ? {
          chinese: typeof /** @type {any} */ (savedState).chinese === 'boolean' ? /** @type {any} */ (savedState).chinese : true,
          scheme: /** @type {any} */ (savedState).scheme || defaultScheme,
          fullWidth: Boolean(/** @type {any} */ (savedState).fullWidth),
        }
      : {
          chinese: true,
          scheme: defaultScheme,
          fullWidth: false,
        };

    const user = this.context.globalState.get(IME_USER_KEY, {});

    return {
      enabled,
      state,
      settings: {
        shiftToggle,
        chinesePunct,
        shiftEnglish,
      },
      user,
    };
  }

  /**
   * 設定是否啟用內建中文輸入法（優先寫入 VS Code Global/Machine 設定；若環境未註冊設定則無縫退回 globalState）
   * @param {boolean} enabled
   */
  async setEnabled(enabled) {
    await writeResilientSetting(
      vscode,
      'knowledgeCards.chineseIme',
      'enabled',
      Boolean(enabled),
      { context: this.context },
    );
  }

  /**
   * 儲存目前的中／英、輸入法方案與全半形狀態
   * @param {{ chinese?: boolean, scheme?: string, fullWidth?: boolean }} state
   */
  async saveState(state) {
    if (!state || typeof state !== 'object') return;
    await this.context.globalState.update(IME_STATE_KEY, {
      chinese: Boolean(state.chinese),
      scheme: typeof state.scheme === 'string' ? state.scheme : 'zhuyin',
      fullWidth: Boolean(state.fullWidth),
    });
  }

  /**
   * 記錄使用者選字偏好（最近選過的字詞優先）
   * @param {string} key
   * @param {string} text
   */
  async learnWord(key, text) {
    if (!key || !text) return;
    const raw = this.context.globalState.get(IME_USER_KEY, {});
    const data = raw && typeof raw === 'object' ? { .../** @type {Record<string, string[]>} */ (raw) } : {};
    const list = (Array.isArray(data[key]) ? data[key] : []).filter((t) => t !== text);
    list.unshift(text);
    data[key] = list.slice(0, 5);
    await this.context.globalState.update(IME_USER_KEY, data);
  }

  /**
   * 根據前端請求載入缺少的詞庫檔
   * @param {string} scheme
   * @param {string[]} alreadyHave
   */
  async loadSchemeFiles(scheme, alreadyHave = []) {
    const needed = SCHEME_FILES[scheme] || SCHEME_FILES.zhuyin;
    const haveSet = new Set(Array.isArray(alreadyHave) ? alreadyHave : []);
    /** @type {Record<string, string>} */
    const files = {};

    await Promise.all(
      needed
        .filter((name) => !haveSet.has(name))
        .map(async (name) => {
          files[name] = await this.readDictFile(name);
        }),
    );

    const user = this.context.globalState.get(IME_USER_KEY, {});
    return { files, user };
  }
}

module.exports = {
  ImeHostService,
};
