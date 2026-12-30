// @ts-nocheck
/* 由 tools/build-ime.js 自動打包自 src/ime/，請勿直接手動編輯此產物 */
'use strict';
(() => {
const defs = {
'content/webviewController.js': function (module, exports, require) {
'use strict';
/**
 * VS Code Webview 離線中文輸入法控制器（支援注音、拼音、倉頡，以及組字與輸入框的 Ctrl+Z 復原／Ctrl+Y 下一步）。
 * 專為 RHEL 8.8 等無系統網頁中文輸入法之環境設計，並支援即時開關控制（預設啟用）。
 */
const { Engine, LABELS } = require('content/engine.js');
const { TapDetector } = require('content/taps.js');
const { Overlay } = require('content/overlay.js');
const { charInput } = require('content/keys.js');
const { editableOf, deepActive, charBefore, insertText, insertDetached, isField } = require('content/editable.js');
const { FieldUndoManager } = require('content/history.js');
const { UserModel } = require('engine/dictionary.js');
const { ctrlSymbol, fullWidthText } = require('engine/punctuation.js');
const { SpecialInput } = require('engine/special.js');

const KEYS = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Enter: 'Enter', Escape: 'Escape', Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
};
const MODIFIERS = new Set([
  'Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'OS', 'Hyper', 'Super', 'Fn',
]);

const DEFAULT_SETTINGS = {
  shiftToggle: 'single',
  doubleCtrl: true,
  schemes: ['zhuyin', 'pinyin', 'cangjie'],
  pageSize: 9,
  maxSyllables: 20,
  fontSize: 17,
  associated: false,
  chinesePunct: false,
  shiftEnglish: true,
  extraCtrl: true,
  inline: true,
  learning: true,
};

const DEFAULT_STATE = {
  chinese: true,
  scheme: 'zhuyin',
  fullWidth: false,
};

/**
 * 判斷鍵盤事件是否為 Ctrl+Z（復原）或 Ctrl+Y / Ctrl+Shift+Z（下一步）
 * @param {KeyboardEvent} e
 * @returns {'undo' | 'redo' | null}
 */
function detectHistoryShortcut(e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  if (e.getModifierState && e.getModifierState('AltGraph')) return null;
  const code = e.code || '';
  const key = (e.key || '').toLowerCase();
  if ((code === 'KeyZ' || key === 'z') && !e.shiftKey) return 'undo';
  if ((code === 'KeyY' || key === 'y') && !e.shiftKey) return 'redo';
  if ((code === 'KeyZ' || key === 'z') && e.shiftKey) return 'redo';
  return null;
}

class HostSyncedUser extends UserModel {
  constructor(postMessage) {
    super();
    this.postMessage = postMessage;
    this.silentReplay = false;
  }
  pick(key, text) {
    if (!this.enabled || this.silentReplay) return;
    super.pick(key, text);
    this.postMessage({ type: 'imeLearn', key, text });
  }
}

class WebviewIme {
  /**
   * @param {{
   *   postMessage: (msg: any) => void,
   *   onStateChange?: (snapshot: { enabled: boolean, chinese: boolean, scheme: string, label: string, fullWidth: boolean }) => void,
   *   onHistoryStateChange?: (status: { canUndo: boolean, canRedo: boolean }) => void
   * }} bridge
   */
  constructor(bridge) {
    this.postMessage = bridge.postMessage;
    this.onStateChange = bridge.onStateChange || (() => {});
    this.onHistoryStateChange = bridge.onHistoryStateChange || (() => {});
    this.featureEnabled = true;
    this.state = { ...DEFAULT_STATE };
    this.settings = { ...DEFAULT_SETTINGS };
    this.engine = new Engine();
    this.user = new HostSyncedUser(this.postMessage);
    this.special = new SpecialInput((code) => this.engine.big5(code));
    this.overlay = new Overlay();
    this.history = new FieldUndoManager();
    this.scheme = null;
    this.schemeId = null;
    this.loading = null;
    this.pendingLoads = new Map();
    this.nextReqId = 1;
    this.queue = [];
    this.target = null;
    this.swallowed = new Map();
    this.released = { code: '', time: 0 };
    // 組字階段（尚未按 Enter 送出前）的操作步驟堆疊，支援組字內 Ctrl+Z / Ctrl+Y
    this.compSteps = [];
    this.compIndex = 0;
    this._suppressInputRecord = false;

    this.taps = new TapDetector({
      onTap: (key) => {
        if (!this.featureEnabled) return;
        if (key === 'Shift' && this.settings.shiftToggle === 'single') this.toggle();
      },
      onDouble: (key) => {
        if (!this.featureEnabled) return;
        if (key === 'Shift' && this.settings.shiftToggle !== 'off') this.toggle();
        else if (key === 'Control' && this.settings.doubleCtrl) this.cycle();
      },
    });
    this.redraw = () => this.render();
  }

  get composing() {
    return this.special.active || !!(this.scheme && this.scheme.isComposing());
  }

  snapshot() {
    return {
      enabled: this.featureEnabled,
      chinese: this.state.chinese,
      scheme: this.state.scheme,
      label: LABELS[this.state.scheme] || '注音',
      fullWidth: this.state.fullWidth,
    };
  }

  emitChange() {
    this.onStateChange(this.snapshot());
  }

  emitHistoryChange(el) {
    const activeEl = el || this.target || editableOf(deepActive());
    const canCompUndo = this.compIndex > 0;
    const canCompRedo = this.compIndex < this.compSteps.length;
    this.onHistoryStateChange({
      canUndo: canCompUndo || Boolean(activeEl && isField(activeEl) && this.history.canUndo(activeEl)),
      canRedo: canCompRedo || Boolean(activeEl && isField(activeEl) && this.history.canRedo(activeEl)),
    });
  }

  _clearComposingHistory() {
    this.compSteps = [];
    this.compIndex = 0;
  }

  /**
   * 記錄組字區內的一步操作（供 Ctrl+Z / Ctrl+Y 重播）
   */
  _recordComposingStep(step, wasComposing) {
    if (!this.composing) {
      this._clearComposingHistory();
      return;
    }
    if (!wasComposing && this.compIndex === 0) {
      this.compSteps = [];
    } else if (this.compIndex < this.compSteps.length) {
      this.compSteps.length = this.compIndex;
    }
    this.compSteps.push(step);
    this.compIndex = this.compSteps.length;
  }

  /**
   * 重播前 k 步組字操作以精準還原組字區（含選字游標與候選視窗）
   * @param {number} targetIndex
   */
  _replayComposingTo(targetIndex) {
    if (!this.scheme) return;
    this.special.cancel();
    this.scheme.reset();
    this.user.silentReplay = true;
    try {
      for (let i = 0; i < targetIndex; i++) {
        const step = this.compSteps[i];
        if (step.op === 'feed') {
          this._execFeedRaw(step.input, true);
        } else if (step.op === 'selectAt') {
          const win = this.scheme.cand || this.scheme.assoc;
          if (win) this.scheme.selectAt(step.value);
        }
      }
    } finally {
      this.user.silentReplay = false;
    }
    this.compIndex = targetIndex;
  }

  /**
   * 執行復原上一步（優先復原組字區步驟，組字區為空時復原輸入框文字）
   * @param {HTMLElement | null} [explicitField]
   * @returns {boolean}
   */
  undo(explicitField) {
    if (this.compIndex > 0 && this.scheme) {
      this._replayComposingTo(this.compIndex - 1);
      this.render();
      this.emitHistoryChange();
      return true;
    }
    const field = explicitField || this.target || editableOf(deepActive());
    if (field && isField(field)) {
      this._clearComposingHistory();
      const ok = this.history.undo(/** @type {any} */ (field));
      this.render();
      this.emitHistoryChange(field);
      return ok;
    }
    return false;
  }

  /**
   * 執行下一步／重做（優先重做組字區步驟，否則重做輸入框文字）
   * @param {HTMLElement | null} [explicitField]
   * @returns {boolean}
   */
  redo(explicitField) {
    if (this.compIndex < this.compSteps.length && this.scheme) {
      this._replayComposingTo(this.compIndex + 1);
      this.render();
      this.emitHistoryChange();
      return true;
    }
    const field = explicitField || this.target || editableOf(deepActive());
    if (field && isField(field)) {
      this._clearComposingHistory();
      const ok = this.history.redo(/** @type {any} */ (field));
      this.render();
      this.emitHistoryChange(field);
      return ok;
    }
    return false;
  }

  /**
   * 供外部在切換卡片或重設表單時重置欄位歷史基準點
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   */
  resetFieldHistory(el) {
    this._clearComposingHistory();
    this.history.reset(el);
    this.emitHistoryChange(el);
  }

  /**
   * 供外部程式插入文字（如貼上並自動轉表格）並寫入一筆獨立可復原步驟
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   * @param {string} text
   * @param {string} [tag]
   */
  insertUndoableFieldText(el, text, tag = 'paste') {
    if (!el || !isField(el)) return;
    if (this.composing) this.flush();
    this._clearComposingHistory();
    this.history.syncSelectionBeforeEdit(el);
    this._suppressInputRecord = true;
    try {
      el.focus();
      insertText(el, text);
    } finally {
      this._suppressInputRecord = false;
    }
    this.history.push(el, tag, false);
    this.emitHistoryChange(el);
  }

  start() {
    this.listen();
    this.focus(deepActive());
    this.emitChange();
  }

  applyHostConfig(payload) {
    if (!payload || typeof payload !== 'object') return;
    if (payload.settings && typeof payload.settings === 'object') {
      this.settings = { ...DEFAULT_SETTINGS, ...payload.settings };
      this.user.enabled = this.settings.learning;
      if (this.scheme) Object.assign(this.scheme.options, this.options());
    }
    if (payload.user && typeof payload.user === 'object') {
      this.user.data = payload.user;
    }
    if (payload.state && typeof payload.state === 'object') {
      this.applyState(payload.state, false);
    }
    if (typeof payload.enabled === 'boolean') {
      this.setEnabled(payload.enabled, false);
    }
    this.emitChange();
  }

  setEnabled(flag, persist = true) {
    const next = Boolean(flag);
    if (this.featureEnabled === next) {
      this.emitChange();
      return;
    }
    this.featureEnabled = next;
    if (!next) {
      if (this.composing) this.flush();
      this._clearComposingHistory();
      this.queue = [];
      this.taps.reset();
      this.swallowed.clear();
      this.target = null;
      this.overlay.hide();
    } else {
      this.focus(deepActive());
      this.prepare();
      this.render();
    }
    if (persist) {
      this.postMessage({ type: 'imeSetEnabled', enabled: next });
    }
    this.emitChange();
  }

  options() {
    const { pageSize, maxSyllables, associated, chinesePunct } = this.settings;
    return {
      pageSize,
      maxSyllables,
      associated,
      chinesePunct,
      width: (t) => (this.state.fullWidth ? fullWidthText(t) : t),
    };
  }

  setState(change, persist = true) {
    const next = { ...this.state, ...change };
    this.applyState(next, persist);
  }

  applyState(s, persist = true) {
    const old = this.state;
    this.state = { ...DEFAULT_STATE, ...s };
    if (!LABELS[this.state.scheme]) this.state.scheme = 'zhuyin';
    if (old.chinese && !this.state.chinese) {
      this.special.cancel();
      if (this.scheme) this.scheme.leaveChinese();
      if (!this.composing) this._clearComposingHistory();
    }
    if (old.scheme !== this.state.scheme && this.composing) this.flush();
    if (this.featureEnabled) {
      this.prepare();
      this.render();
    }
    if (persist) {
      this.postMessage({ type: 'imeSaveState', state: this.state });
    }
    this.emitChange();
  }

  toggle() {
    if (!this.featureEnabled) return;
    this.setState({ chinese: !this.state.chinese });
    this.bell(this.state.chinese ? '中' : '英');
  }

  setScheme(schemeId) {
    if (!LABELS[schemeId]) return;
    this.setState({ chinese: true, scheme: schemeId });
    if (this.featureEnabled) {
      this.bell('中·' + LABELS[schemeId]);
    }
  }

  cycle() {
    if (!this.featureEnabled) return;
    const list = this.settings.schemes.length ? this.settings.schemes : DEFAULT_SETTINGS.schemes;
    const i = list.indexOf(this.state.scheme);
    const nextScheme = this.state.chinese || i < 0 ? list[(i + 1) % list.length] : this.state.scheme;
    this.setState({ chinese: true, scheme: nextScheme });
    this.bell('中·' + LABELS[this.state.scheme]);
  }

  toggleWidth() {
    if (!this.featureEnabled) return;
    this.setState({ fullWidth: !this.state.fullWidth });
    this.bell(this.state.fullWidth ? '全形' : '半形');
  }

  bell(text) {
    this.overlay.flash(text, this.redraw);
    this.render();
  }

  prepare() {
    if (!this.featureEnabled) return;
    const id = this.state.scheme;
    if (!this.state.chinese || !this.target || this.schemeId === id || this.loading === id) return;

    const needed = id === 'cangjie'
      ? ['cangjie.txt', 'big5.txt']
      : (id === 'pinyin' ? ['bopomofo.txt', 'pinyin.json', 'big5.txt'] : ['bopomofo.txt', 'big5.txt']);
    const have = this.engine.files;
    if (needed.every((f) => have.includes(f))) {
      this.scheme = this.engine.create(id, this.user, this.options());
      this.schemeId = id;
      this.render();
      return;
    }

    this.loading = id;
    const reqId = this.nextReqId++;
    this.pendingLoads.set(reqId, id);
    this.postMessage({
      type: 'imeLoadDict',
      reqId,
      scheme: id,
      have,
    });
  }

  receiveDictResponse(msg) {
    const id = this.pendingLoads.get(msg.reqId);
    this.pendingLoads.delete(msg.reqId);
    if (!id) return;

    if (msg.error) {
      if (this.loading === id) this.loading = null;
      this.queue = [];
      this.bell('詞庫載入失敗');
      return;
    }

    if (msg.files) {
      this.engine.add(msg.files);
    }
    if (msg.user && typeof msg.user === 'object') {
      this.user.data = msg.user;
    }
    if (this.loading !== id) return;
    this.loading = null;
    this.scheme = this.engine.create(id, this.user, this.options());
    this.schemeId = id;
    const queue = this.queue;
    this.queue = [];
    for (const input of queue) this.feed(input);
    this.render();
  }

  _execFeedRaw(input, isReplay = false) {
    let r;
    if (this.special.active) {
      r = this.special.handle(input);
      if (r.commit && this.scheme.isComposing()) r = this.scheme.insertLiteral(r.commit);
    } else if (input.kind === 'symbol') r = this.scheme.insertLiteral(input.ch);
    else if (input.kind === 'literal') r = this.literal(input.ch);
    else if (input.kind === 'char' && input.ch === '`') {
      if (this.schemeId !== 'pinyin') this.scheme.leaveChinese();
      this.special.start();
      r = {};
    } else r = this.scheme.handle(input);

    if (!isReplay) {
      if (r.commit) this.commit(r.commit);
      if (r.bell) this.bell(r.bell);
    }
    return r;
  }

  feed(input) {
    const wasComposing = this.composing;
    const r = this._execFeedRaw(input, false);
    this._recordComposingStep({ op: 'feed', input }, wasComposing);
    this.emitHistoryChange();
    return !!r.passthrough;
  }

  literal(ch) {
    return this.scheme.isComposing() ? this.scheme.insertLiteral(ch) : { commit: this.options().width(ch) };
  }

  commit(text) {
    if (!this.target || !text) return;
    const el = this.target;
    if (isField(el)) {
      this.history.syncSelectionBeforeEdit(/** @type {any} */ (el));
    }
    this._suppressInputRecord = true;
    try {
      if (editableOf(deepActive()) === el) insertText(el, text);
      else insertDetached(el, text);
    } finally {
      this._suppressInputRecord = false;
    }
    if (isField(el)) {
      this.history.push(/** @type {any} */ (el), 'ime', false);
      this.emitHistoryChange(el);
    }
  }

  flush() {
    this.special.cancel();
    if (this.scheme && this.scheme.isComposing()) this.commit(this.scheme.flush());
    this._clearComposingHistory();
    this.render();
    this.emitHistoryChange();
  }

  focus(el) {
    const editable = editableOf(el);
    if (editable && isField(editable)) {
      this.history.ensure(/** @type {any} */ (editable));
    }
    const next = this.featureEnabled ? editable : null;
    if (next === this.target) {
      this.emitHistoryChange(editable);
      return;
    }
    if (this.target && this.composing && !this.moving) {
      this.moving = true;
      this.flush();
      this.moving = false;
    }
    this._clearComposingHistory();
    this.queue = [];
    this.target = next;
    this.prepare();
    this.render();
    this.emitHistoryChange(editable);
  }

  listen() {
    const on = (type, fn) => window.addEventListener(type, (e) => e.isTrusted && fn(e), true);
    on('keydown', (e) => this.onKeyDown(e));
    on('keypress', (e) => this.swallowed.has(e.code) && this.eat(e));
    on('keyup', (e) => {
      if (this.swallowed.delete(e.code)) {
        this.released = { code: e.code, time: e.timeStamp };
        this.eat(e);
      }
      if (!this.featureEnabled) return;
      this.taps.keyup(e);
    });

    // 追蹤直接英數輸入／刪除／剪下等原生變更到 FieldUndoManager
    window.addEventListener('beforeinput', (e) => {
      if (this._suppressInputRecord || this.history.applying) return;
      const field = editableOf(e.composedPath()[0]);
      if (field && isField(field)) {
        this.history.syncSelectionBeforeEdit(/** @type {any} */ (field));
      }
    }, true);

    window.addEventListener('input', (e) => {
      if (this._suppressInputRecord || this.history.applying) return;
      const field = editableOf(e.composedPath()[0]);
      if (field && isField(field)) {
        const it = /** @type {InputEvent} */ (e).inputType || '';
        if (it === 'historyUndo' || it === 'historyRedo') return;
        const isDelete = it.startsWith('delete');
        const isPasteOrDrop = it.includes('Paste') || it.includes('Drop') || it === 'insertFromPaste';
        const tag = isPasteOrDrop ? 'paste' : (isDelete ? 'delete' : 'type');
        this.history.push(/** @type {any} */ (field), tag, !isPasteOrDrop);
        this.emitHistoryChange(field);
      }
    }, true);

    window.addEventListener('focusin', () => this.moving || this.focus(deepActive()), true);
    window.addEventListener('focusout', () => {
      if (this.moving) return;
      setTimeout(() => this.moving || !document.hasFocus() || this.focus(deepActive()), 0);
    }, true);
    on('blur', (e) => {
      if (e.target !== window) return;
      this.taps.reset();
      this.swallowed.clear();
      this.focus(deepActive());
    });
    for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu']) {
      on(t, (e) => this.onMouse(e));
    }
    const move = (force) => this.featureEnabled && this.target && this.overlay.place(this.target, force);
    window.addEventListener('resize', () => move(true), true);
    window.addEventListener('scroll', () => move(false), true);
    setInterval(() => {
      if (!this.featureEnabled || !this.target) return;
      if (!this.target.isConnected) this.focus(deepActive());
      else move(false);
    }, 700);
  }

  eat(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  onMouse(e) {
    if (!this.featureEnabled) return;
    const hit = this.overlay.hit(e);
    if (!hit) {
      this.taps.mouse();
      if (e.type === 'pointerdown' || e.type === 'mousedown') {
        if (this.composing) this.flush();
      }
      return;
    }
    e.stopImmediatePropagation();
    if (!e.type.startsWith('pointer')) e.preventDefault();
    if (e.type !== 'mousedown' || e.button !== 0) return;
    const win = this.scheme && (this.scheme.cand || this.scheme.assoc);
    switch (hit.action) {
      case 'toggle': this.toggle(); break;
      case 'cycle': this.cycle(); break;
      case 'width': this.toggleWidth(); break;
      case 'prev': if (win) win.prevPage(); break;
      case 'next': if (win) win.nextPage(); break;
      case 'expand': if (win) win.expanded = !win.expanded; break;
      case 'pick': {
        const wasComposing = this.composing;
        const idx = Number(hit.value);
        const r = win ? this.scheme.selectAt(idx) : {};
        if (r.commit) this.commit(r.commit);
        this._recordComposingStep({ op: 'selectAt', value: idx }, wasComposing);
        this.emitHistoryChange();
        break;
      }
      default:
    }
    this.render();
  }

  onKeyDown(e) {
    const el = editableOf(e.composedPath()[0]) || editableOf(deepActive());
    if (!el) return;
    if (isField(el)) {
      this.history.ensure(/** @type {any} */ (el));
    }

    // 無論內建輸入法開或關，只要不在系統原生 IME 組字中，皆支援輸入框與組字區的 Ctrl+Z / Ctrl+Y
    if (!(e.isComposing || e.keyCode === 229)) {
      const histAction = detectHistoryShortcut(e);
      if (histAction === 'undo') {
        this.taps.reset();
        this.undo(el);
        this.swallowed.set(e.code, e.timeStamp);
        this.eat(e);
        return;
      }
      if (histAction === 'redo') {
        this.taps.reset();
        this.redo(el);
        this.swallowed.set(e.code, e.timeStamp);
        this.eat(e);
        return;
      }
    }

    if (!this.featureEnabled) return;
    if (el !== this.target) this.focus(el);
    if (!this.target) return;
    this.taps.keydown(e);
    if (MODIFIERS.has(e.key)) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (this.process(e)) {
      this.swallowed.set(e.code, e.timeStamp);
      this.eat(e);
      this.render();
    } else if ((e.key === 'Enter' || e.key === 'Escape') && this.isRepeat(e)) {
      this.swallowed.set(e.code, e.timeStamp);
      this.eat(e);
    } else {
      this.swallowed.delete(e.code);
    }
  }

  isRepeat(e) {
    if (this.swallowed.has(e.code)) return e.repeat || e.timeStamp - this.swallowed.get(e.code) <= 1000;
    return this.released.code === e.code && e.timeStamp - this.released.time <= 15;
  }

  process(e) {
    const { chinese, fullWidth } = this.state;
    const isChar = [...e.key].length === 1;

    if (e.key === ' ' && e.shiftKey && !e.altKey && !e.metaKey) {
      if (e.ctrlKey) return this.cycle(), true;
      if (chinese) return this.toggleWidth(), true;
    }

    const ready = this.scheme && this.schemeId === this.state.scheme;
    if (chinese && !ready) return this.enqueue(e, isChar);

    const composing = this.composing;
    if (e.key === 'Enter' && composing && (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey)) {
      this.feed({ kind: 'key', name: 'Enter' });
      return true;
    }
    if (e.altKey || e.metaKey || e.ctrlKey || e.getModifierState('AltGraph')) {
      const sym = chinese && e.ctrlKey && !e.altKey && !e.metaKey ? ctrlSymbol(e.key, this.settings.extraCtrl) : null;
      if (sym) {
        this.special.cancel();
        this.feed({ kind: 'symbol', ch: sym });
        return true;
      }
      if (composing) this.flush();
      return false;
    }

    if (isChar) {
      if (chinese) {
        const input = charInput(e, this.settings.shiftEnglish);
        if (this.settings.chinesePunct) input.lastChar = charBefore(this.target);
        this.feed(input);
        return true;
      }
      if (composing) return this.feed({ kind: 'literal', ch: e.key }), true;
      if (fullWidth) return this.commit(fullWidthText(e.key)), true;
      return false;
    }

    if (!composing) return false;
    const name = KEYS[e.key];
    if (!name || (!chinese && /^(Up|Down|PageUp|PageDown)$/.test(name))) {
      if (/^(F\d+|Insert)$/.test(e.key) || name) this.flush();
      return false;
    }
    return !this.feed({ kind: 'key', name });
  }

  enqueue(e, isChar) {
    this.prepare();
    if (e.ctrlKey || e.altKey || e.metaKey) return false;
    if (isChar) {
      this.queue.push(charInput(e, this.settings.shiftEnglish));
      this.bell('載入詞庫…');
      return true;
    }
    if (!this.queue.length || !KEYS[e.key]) return false;
    this.queue.push({ kind: 'key', name: KEYS[e.key] });
    return true;
  }

  render() {
    if (!this.featureEnabled || !this.target) {
      this.overlay.hide();
      return;
    }
    let v = { preedit: '', caret: null, anchor: 0, candidates: null };
    if (this.scheme) v = this.scheme.view();
    if (this.special.active) {
      const at = v.caret === null ? v.preedit.length : v.caret;
      const pre = this.special.view().preedit;
      v = { preedit: v.preedit.slice(0, at) + pre + v.preedit.slice(at), caret: at + pre.length, anchor: at, candidates: null };
    }
    const s = this.state;
    const inModalDialog = Boolean(this.target && this.target.closest && this.target.closest('dialog[open]'));
    this.overlay.render(this.target, v, {
      chinese: s.chinese,
      label: LABELS[s.scheme],
      fullWidth: s.fullWidth,
      showBadge: inModalDialog,
      fontSize: this.settings.fontSize,
      inline: this.settings.inline,
    });
  }
}

if (typeof window !== 'undefined') {
  window.createKnowledgeCardsIme = (bridge) => new WebviewIme(bridge);
}

module.exports = { WebviewIme, LABELS, detectHistoryShortcut };

},
'content/engine.js': function (module, exports, require) {
'use strict';
/** 在網頁框架中延遲載入詞庫；按鍵處理必須同步，所以引擎直接在內容腳本中執行 */
const { BopomofoDictionary, CangjieDictionary, PinyinTable } = require('engine/dictionary.js');
const { ZhuyinScheme } = require('engine/zhuyin.js');
const { PinyinScheme } = require('engine/pinyin.js');
const { CangjieScheme } = require('engine/cangjie.js');
const { Big5Table } = require('engine/special.js');

const LABELS = { zhuyin: '注音', pinyin: '拼音', cangjie: '倉頡' };

class Engine {
  constructor() {
    this.parts = {}; // 檔名 → 已建立索引的詞庫
  }

  get files() {
    return Object.keys(this.parts);
  }

  /** files：{檔名: 內容} */
  add(files) {
    const make = {
      'bopomofo.txt': (t) => new BopomofoDictionary(t),
      'cangjie.txt': (t) => new CangjieDictionary(t),
      'pinyin.json': (t) => new PinyinTable(t),
      'big5.txt': (t) => new Big5Table(t),
    };
    for (const [name, text] of Object.entries(files)) if (!this.parts[name]) this.parts[name] = make[name](text);
  }

  create(id, user, options) {
    const p = this.parts;
    if (id === 'pinyin') return new PinyinScheme(p['bopomofo.txt'], p['pinyin.json'], user, options);
    if (id === 'cangjie') return new CangjieScheme(p['cangjie.txt'], user, options);
    return new ZhuyinScheme(p['bopomofo.txt'], user, options);
  }

  big5(code) {
    return this.parts['big5.txt'] ? this.parts['big5.txt'].lookup(code) : null;
  }
}

module.exports = { Engine, LABELS };

},
'engine/dictionary.js': function (module, exports, require) {
'use strict';
/**
 * 詞庫與整句轉換（不依賴瀏覽器，可用 Node.js 單獨測試）
 */

const TONE_RE = /[ˊˇˋ˙]/g;
const EMPTY = Object.freeze([]);

/** 以 code point 計算字串長度 */
const cpLen = (s) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

function forEachLine(text, fn) {
  let start = 0;
  const n = text.length;
  while (start < n) {
    let end = text.indexOf('\n', start);
    if (end < 0) end = n;
    let line = text.slice(start, end);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    start = end + 1;
    if (line) fn(line);
  }
}

/** 簡單的 FIFO 快取 */
class Cache {
  constructor(limit) {
    this.limit = limit;
    this.map = new Map();
  }
  get(k) {
    return this.map.get(k);
  }
  set(k, v) {
    if (this.map.size >= this.limit) this.map.delete(this.map.keys().next().value);
    this.map.set(k, v);
  }
}

/**
 * 注音詞庫：reading（例如 "ㄓㄨㄥ-ㄨㄣˊ"）→ [{text, score}]（分數高到低）
 *
 * 為了節省記憶體，原始文字整份保留，只建立「讀音 → 該行位置」的索引，
 * 查詢時才解析該行並放入快取。
 */
class BopomofoDictionary {
  constructor(text) {
    this.text = text;
    this.index = new Map();
    const n = text.length;
    let start = 0;
    while (start < n) {
      let nl = text.indexOf('\n', start);
      if (nl < 0) nl = n;
      const tab = text.indexOf('\t', start);
      if (tab > start && tab < nl) this.index.set(text.slice(start, tab), tab + 1);
      start = nl + 1;
    }
    this._cache = new Cache(20000);
    this._toneless = null;
    this._assoc = null;
  }

  /** 讀音那一行未解析的欄位：[詞, 分數, 詞, 分數, ...] */
  _rawParts(reading) {
    const off = this.index.get(reading);
    if (off === undefined) return null;
    let end = this.text.indexOf('\n', off);
    if (end < 0) end = this.text.length;
    if (this.text.charCodeAt(end - 1) === 13) end--;
    return this.text.slice(off, end).split('\t');
  }

  /**
   * 關聯詞：以 text（讀音 reading）開頭的較長詞，分數高到低。回傳 [[完整詞, 完整讀音]]
   * 第一次呼叫時才建立索引。
   */
  associated(text, reading, limit = 100) {
    if (!text) return [];
    if (!this._assoc) this._buildAssoc();
    const first = String.fromCodePoint(text.codePointAt(0));
    const prefix = reading + '-';
    const n = cpLen(text);
    const out = [];
    const seen = new Set();
    for (const [phrase, key] of this._assoc.get(first) || EMPTY) {
      if (cpLen(phrase) > n && phrase.startsWith(text) && key.startsWith(prefix) && !seen.has(phrase)) {
        seen.add(phrase);
        out.push([phrase, key]);
        if (out.length >= limit) break;
      }
    }
    return out;
  }

  _buildAssoc() {
    const tmp = new Map();
    for (const key of this.index.keys()) {
      if (!key.includes('-')) continue;
      const n = key.split('-').length;
      const parts = this._rawParts(key);
      for (let i = 0; i + 1 < parts.length; i += 2) {
        const phrase = parts[i];
        if (cpLen(phrase) !== n) continue; // 只收字數與音節數相同的詞，才能補上讀音
        const first = String.fromCodePoint(phrase.codePointAt(0));
        let list = tmp.get(first);
        if (!list) tmp.set(first, (list = []));
        list.push([Number(parts[i + 1]), phrase, key]);
      }
    }
    this._assoc = new Map();
    for (const [ch, list] of tmp) {
      list.sort((a, b) => b[0] - a[0]);
      this._assoc.set(
        ch,
        list.map(([, p, k]) => [p, k])
      );
    }
  }

  get(reading) {
    let list = this._cache.get(reading);
    if (list) return list;
    const parts = this._rawParts(reading);
    if (!parts) return EMPTY;
    list = [];
    for (let i = 0; i + 1 < parts.length; i += 2) list.push({ text: parts[i], score: Number(parts[i + 1]) });
    this._cache.set(reading, list);
    return list;
  }

  has(reading) {
    return this.index.has(reading);
  }

  /** 所有讀音 */
  keys() {
    return this.index.keys();
  }

  /** 無聲調查詢（拼音用），例如 "ㄓㄨㄥ-ㄨㄣ" */
  getToneless(tk) {
    if (!this._toneless) this._buildToneless();
    let list = this._tonelessCache.get(tk);
    if (list) return list;
    const keys = this._toneless.get(tk);
    if (!keys) return EMPTY;
    if (keys.length === 1) list = this.get(keys[0]);
    else {
      const merged = new Map();
      for (const k of keys) {
        for (const e of this.get(k)) {
          const old = merged.get(e.text);
          if (old === undefined || e.score > old) merged.set(e.text, e.score);
        }
      }
      list = [];
      for (const [text, score] of merged) list.push({ text, score });
      list.sort((a, b) => b.score - a.score);
    }
    this._tonelessCache.set(tk, list);
    return list;
  }

  /**
   * 第一個音節為 syllable 的所有無聲調讀音（字串陣列）。
   * 用於簡拼（例如 zgr）這類每個位置都有很多可能音節的查詢。
   */
  getTonelessByFirst(syllable) {
    if (!this._toneless) this._buildToneless();
    return this._byFirst.get(syllable) || EMPTY;
  }

  _buildToneless() {
    this._toneless = new Map();
    this._byFirst = new Map();
    this._tonelessCache = new Cache(20000);
    for (const key of this.index.keys()) {
      const tk = key.replace(TONE_RE, '');
      const keys = this._toneless.get(tk);
      if (keys) {
        keys.push(key);
        continue;
      }
      this._toneless.set(tk, [key]);
      const dash = tk.indexOf('-');
      const first = dash < 0 ? tk : tk.slice(0, dash);
      let group = this._byFirst.get(first);
      if (!group) this._byFirst.set(first, (group = []));
      group.push(tk);
    }
  }
}

/**
 * 倉頡字表：code → [字]（依常用度），並支援前綴與萬用字元（*）查詢
 */
class CangjieDictionary {
  constructor(text) {
    this.byCode = new Map();
    this.rank = new Map();
    let i = 0;
    forEachLine(text, (line) => {
      const tab = line.indexOf('\t');
      if (tab < 0) return;
      const ch = line.slice(0, tab);
      const code = line.slice(tab + 1);
      if (!this.rank.has(ch)) this.rank.set(ch, i++);
      let list = this.byCode.get(code);
      if (!list) this.byCode.set(code, (list = []));
      list.push(ch);
    });
    this.codes = [...this.byCode.keys()].sort();
  }

  exact(code) {
    return this.byCode.get(code) || EMPTY;
  }

  /** 以 code 為前綴（不含完全相同）的字，依常用度排序 */
  prefix(code, limit = 200) {
    const out = [];
    // 二分搜尋第一個 >= code 的位置
    let lo = 0;
    let hi = this.codes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.codes[mid] < code) lo = mid + 1;
      else hi = mid;
    }
    for (let k = lo; k < this.codes.length && this.codes[k].startsWith(code); k++) {
      if (this.codes[k] === code) continue;
      for (const ch of this.byCode.get(this.codes[k])) out.push(ch);
    }
    return this._sortByRank(out).slice(0, limit);
  }

  /** 萬用字元查詢：* 代表任意多個碼 */
  wildcard(pattern, limit = 200) {
    const re = new RegExp('^' + pattern.replace(/\*/g, '[a-z]*') + '$');
    const out = [];
    for (const code of this.codes) {
      if (re.test(code)) for (const ch of this.byCode.get(code)) out.push(ch);
    }
    return this._sortByRank(out).slice(0, limit);
  }

  _sortByRank(chars) {
    const r = this.rank;
    return chars.sort((a, b) => r.get(a) - r.get(b));
  }
}

/**
 * 拼音音節表：無聲調拼音 → 無聲調注音
 */
class PinyinTable {
  constructor(json) {
    const table = typeof json === 'string' ? JSON.parse(json) : json;
    /** @type {Map<string,string[]>} */
    this.full = new Map(Object.entries(table));
    // ü 的替代拼法：lv/nv 已在資料中；補上 jv qv xv yv → ju qu xu yu、lve nve → lue nue
    for (const [py, opts] of [...this.full]) {
      if (/^[jqxy]u/.test(py)) this._alias(py.replace(/^([jqxy])u/, '$1v'), opts);
      if (/^[ln]ue$/.test(py)) this._alias(py.replace('ue', 've'), opts);
    }
    this.maxLen = Math.max(...[...this.full.keys()].map((k) => k.length));
    /** 前綴 → 所有以此開頭的音節對應的注音（不含本身即完整音節者） */
    this.prefixes = new Map();
    for (const [py, opts] of this.full) {
      for (let k = 1; k < py.length; k++) {
        const p = py.slice(0, k);
        let set = this.prefixes.get(p);
        if (!set) this.prefixes.set(p, (set = new Set()));
        for (const o of opts) set.add(o);
      }
    }
  }

  _alias(alias, opts) {
    if (!this.full.has(alias)) this.full.set(alias, opts);
  }

  /**
   * 將拼音字串切成音節。回傳 [{text, start, end, options, kind}]，
   * kind：'full' 完整音節、'partial' 未打完（前綴）、'raw' 無法解析的字元。
   * 切分原則：未完成音節最少 → 音節數最少 → 前面的音節盡量長。
   */
  segment(input) {
    const result = [];
    let offset = 0;
    for (const chunk of input.split("'")) {
      if (chunk) this._segmentChunk(chunk, offset, result);
      offset += chunk.length + 1;
    }
    return result;
  }

  _segmentChunk(s, base, out) {
    const n = s.length;
    // best[i] = 從 i 到結尾的最佳切法成本 [partial 數, 段數]
    const best = new Array(n + 1);
    const next = new Array(n + 1);
    best[n] = [0, 0];
    for (let i = n - 1; i >= 0; i--) {
      let bestCost = null;
      let bestJ = -1;
      let bestKind = 'raw';
      for (let j = Math.min(n, i + this.maxLen); j > i; j--) {
        const sub = s.slice(i, j);
        let kind = null;
        if (this.full.has(sub)) kind = 'full';
        else if (this.prefixes.has(sub)) kind = 'partial';
        if (!kind) continue;
        const rest = best[j];
        const cost = [rest[0] + (kind === 'partial' ? 1 : 0), rest[1] + 1];
        if (!bestCost || cost[0] < bestCost[0] || (cost[0] === bestCost[0] && cost[1] < bestCost[1])) {
          bestCost = cost;
          bestJ = j;
          bestKind = kind;
        }
      }
      if (!bestCost) {
        // 無法解析的字元：自成一段，成本很高
        const rest = best[i + 1];
        bestCost = [rest[0] + 100, rest[1] + 1];
        bestJ = i + 1;
        bestKind = 'raw';
      }
      best[i] = bestCost;
      next[i] = [bestJ, bestKind];
    }
    for (let i = 0; i < n; ) {
      const [j, kind] = next[i];
      const text = s.slice(i, j);
      let options;
      if (kind === 'full') options = this.full.get(text);
      else if (kind === 'partial') options = [...this.prefixes.get(text)];
      else options = [];
      out.push({ text, start: base + i, end: base + j, options, kind });
      i = j;
    }
  }
}

/**
 * 最佳路徑（整句轉換）：在 n 個位置上找出分數總和最高的詞組切分。
 * lookup(i, j) 回傳 {text, score} 或 null。
 * 回傳 [{start, end, text}]，若無法走完則回傳 null。
 */
function walk(n, lookup, maxSpan) {
  const best = new Array(n + 1).fill(-Infinity);
  const back = new Array(n + 1);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    for (let i = Math.max(0, j - maxSpan); i < j; i++) {
      if (best[i] === -Infinity) continue;
      const e = lookup(i, j);
      if (!e) continue;
      const s = best[i] + e.score;
      if (s > best[j]) {
        best[j] = s;
        back[j] = { start: i, end: j, text: e.text };
      }
    }
  }
  if (best[n] === -Infinity) return null;
  const segs = [];
  for (let j = n; j > 0; j = back[j].start) segs.unshift(back[j]);
  return segs;
}

/**
 * 選字學習：記錄使用者對某個讀音／字碼選過的字詞（最近使用者優先）
 */
class UserModel {
  constructor(data, onChange) {
    this.data = data && typeof data === 'object' ? data : {};
    this.onChange = onChange || (() => {});
    this.enabled = true;
  }

  preferred(key) {
    return (this.enabled && this.data[key]) || EMPTY;
  }

  pick(key, text) {
    if (!this.enabled) return;
    const list = (this.data[key] || []).filter((t) => t !== text);
    list.unshift(text);
    this.data[key] = list.slice(0, 5);
    this.onChange(this.data);
  }

  clear() {
    this.data = {};
    this.onChange(this.data);
  }
}

/**
 * 依學習記錄重新排序候選：學過的字詞排前面。
 * entries: [{text, score}]（已依分數排序）
 */
function applyPreference(entries, preferred) {
  if (!preferred.length || !entries.length) return entries;
  const front = [];
  const pset = new Set();
  for (const p of preferred) {
    const e = entries.find((x) => x.text === p);
    if (e) {
      front.push(e);
      pset.add(p);
    }
  }
  if (!front.length) return entries;
  return front.concat(entries.filter((e) => !pset.has(e.text)));
}

/** 取得最適合用於整句轉換的詞：有學習記錄時以學過的詞取代第一名（分數沿用第一名） */
function topEntry(entries, preferred) {
  if (!entries.length) return null;
  for (const p of preferred) {
    const e = entries.find((x) => x.text === p);
    if (e) return e === entries[0] ? e : { text: e.text, score: entries[0].score };
  }
  return entries[0];
}

const LEARNED_MARGIN = 0.01;

/** 第 i 到 j 個讀音「不當成一個詞」（拆成較短的詞）時的最高分；無法拆開時回傳 -Infinity */
function splitScore(i, j, lookup, maxSpan) {
  const best = new Map([[i, 0]]);
  for (let b = i + 1; b <= j; b++) {
    let top = -Infinity;
    for (let a = Math.max(i, b - maxSpan); a < b; a++) {
      if ((a === i && b === j) || best.get(a) === -Infinity) continue;
      const e = lookup(a, b);
      if (e) top = Math.max(top, best.get(a) + e.score);
    }
    best.set(b, top);
  }
  return best.get(j);
}

/**
 * 學過的多字詞：分數至少比同一段讀音的其他切法高一點，整句轉換才會選它。
 * 例如學過「乘法」後，要贏過「成」＋「法」兩個單字；與前後文組成其他詞的比較不受影響。
 */
function learnedScore(entry, preferred, i, j, lookup, maxSpan) {
  if (!entry || j - i < 2 || !preferred.includes(entry.text)) return entry;
  const alt = splitScore(i, j, lookup, maxSpan);
  return alt >= entry.score ? { text: entry.text, score: alt + LEARNED_MARGIN } : entry;
}

module.exports = {
  BopomofoDictionary,
  CangjieDictionary,
  PinyinTable,
  UserModel,
  walk,
  applyPreference,
  topEntry,
  learnedScore,
  cpLen,
  TONE_RE,
};

},
'engine/zhuyin.js': function (module, exports, require) {
'use strict';
/**
 * 注音輸入（標準／大千鍵盤排列），整句智慧選字，操作方式比照微軟注音
 *
 *  1ㄅ 2ㄉ 3ˇ 4ˋ 5ㄓ 6ˊ 7˙ 8ㄚ 9ㄞ 0ㄢ -ㄦ
 *  qㄆ wㄊ eㄍ rㄐ tㄔ yㄗ uㄧ iㄛ oㄟ pㄣ
 *  aㄇ sㄋ dㄎ fㄑ gㄕ hㄘ jㄨ kㄜ lㄠ ;ㄤ
 *  zㄈ xㄌ cㄏ vㄒ bㄖ nㄙ mㄩ ,ㄝ .ㄡ /ㄥ
 *  空白鍵：一聲
 *
 * 組字區：
 *   ↓ 或 空白鍵（沒有注音符號時）  開啟候選字視窗
 *   ↑                         不開視窗，直接換成下一個候選字
 *   ← → Home End              移動游標；候選字是游標後面那個字（游標在最後時為最後一個字）
 *   Enter                     送出；Esc 清除整個組字區
 * 候選字視窗：
 *   ↓ ↑ 移動、空白鍵／PageDown 下一頁、PageUp 上一頁、Tab 或 → 往右展開成表格（每一欄是一頁，← → 換欄）、
 *   數字鍵或 Enter 選字（選字後游標移到下一個字）、Esc 關閉；最後一個候選是注音本身
 * 關聯詞（設定開啟時）：選字後顯示接續的詞，Shift + 數字選取、空白鍵下一頁
 *
 * 組字區中的數字、英文、符號（比照微軟注音）：
 *   組字區有內容時，數字鍵盤的數字、符號、切換成英文後打的英文依序放進組字區（游標處），
 *   按 Enter 才一起送出；放進去時，沒打完的注音直接刪除。組字區空的時候直接輸入。
 */

const { walk, applyPreference, topEntry, learnedScore } = require('engine/dictionary.js');
const { CandidateList, lastCharOf } = require('engine/candidates.js');
const { Punctuator } = require('engine/punctuation.js');

const LAYOUT = {
  1: 'ㄅ', q: 'ㄆ', a: 'ㄇ', z: 'ㄈ',
  2: 'ㄉ', w: 'ㄊ', s: 'ㄋ', x: 'ㄌ',
  e: 'ㄍ', d: 'ㄎ', c: 'ㄏ',
  r: 'ㄐ', f: 'ㄑ', v: 'ㄒ',
  5: 'ㄓ', t: 'ㄔ', g: 'ㄕ', b: 'ㄖ',
  y: 'ㄗ', h: 'ㄘ', n: 'ㄙ',
  u: 'ㄧ', j: 'ㄨ', m: 'ㄩ',
  8: 'ㄚ', i: 'ㄛ', k: 'ㄜ', ',': 'ㄝ',
  9: 'ㄞ', o: 'ㄟ', l: 'ㄠ', '.': 'ㄡ',
  0: 'ㄢ', p: 'ㄣ', ';': 'ㄤ', '/': 'ㄥ',
  '-': 'ㄦ',
};
const TONES = { 6: 'ˊ', 3: 'ˇ', 4: 'ˋ', 7: '˙' };
const INITIALS = 'ㄅㄆㄇㄈㄉㄊㄋㄌㄍㄎㄏㄐㄑㄒㄓㄔㄕㄖㄗㄘㄙ';
const MEDIALS = 'ㄧㄨㄩ';
const MAX_SPAN = 8;
const SHIFT_DIGITS = '!@#$%^&*('; // 美式鍵盤的 Shift+1 … Shift+9
const LIT = '\x1f'; // 組字區中原樣輸出的字元（數字、英文、符號）：以 LIT + 字元存放在 syllables 中

const isLiteral = (syllable) => syllable.startsWith(LIT);
const identity = (t) => t;

class ZhuyinScheme {
  /**
   * @param {import('../dictionary').BopomofoDictionary} dict
   * @param {import('../dictionary').UserModel} user
   * @param {{pageSize:number, chinesePunct:boolean, maxSyllables:number, associated?:boolean}} options
   */
  constructor(dict, user, options) {
    this.dict = dict;
    this.user = user;
    this.options = options;
    this.punct = new Punctuator('zhuyin');
    this.reset();
  }

  get id() {
    return 'zhuyin';
  }

  reset() {
    this.syllables = [];
    this.cursor = 0;
    this.pins = []; // [{start, end, text, learn}]：learn 為延後學習的 key（↑ 換字用）
    this.partial = { i: '', m: '', f: '' };
    this.cand = null; // 轉換候選字視窗
    this.assoc = null; // 關聯詞視窗
  }

  partialText() {
    return this.partial.i + this.partial.m + this.partial.f;
  }

  isComposing() {
    return this.syllables.length > 0 || this.partialText() !== '';
  }

  hasWindow() {
    return this.cand !== null || this.assoc !== null;
  }

  handle(input) {
    return input.kind === 'char' ? this._char(input.ch, input.lastChar) : this._key(input.name);
  }

  // -------------------------------------------------------------------------
  _char(ch, lastChar) {
    // 中文模式只輸入中文：大寫字母（Caps Lock 或 Shift）一律當成小寫的注音鍵
    if (/^[A-Z]$/.test(ch)) ch = ch.toLowerCase();

    if (this.assoc) {
      const k = SHIFT_DIGITS.indexOf(ch);
      if (k >= 0) {
        const item = this.assoc.pick(k);
        return item ? this._selectAssoc(item) : {};
      }
      if (ch === ' ') {
        this.assoc.nextPage();
        return {};
      }
      this.assoc = null; // 其他按鍵：關閉關聯詞並照常處理
    }

    if (this.cand) {
      if (/^[1-9]$/.test(ch)) {
        const item = this.cand.pick(Number(ch) - 1);
        if (item) this._select(item);
        return {};
      }
      if (ch === ' ') {
        this.cand.nextPage();
        return {};
      }
      this.cand = null; // 其他按鍵：關閉候選窗並照常處理
    }

    const comp = LAYOUT[ch];
    if (comp) {
      if (INITIALS.includes(comp)) this.partial.i = comp;
      else if (MEDIALS.includes(comp)) this.partial.m = comp;
      else this.partial.f = comp;
      return {};
    }

    if (ch === ' ' || TONES[ch]) {
      const p = this.partialText();
      if (p) return this._completeSyllable(p + (ch === ' ' ? '' : TONES[ch]));
      if (ch === ' ') {
        if (this.syllables.length) {
          this._openCandidates();
          // 游標處是數字、英文等沒有候選字的字元：當成空白放進組字區
          if (!this.cand) return this.insertLiteral(' ');
          return {};
        }
        return { commit: (this.options.width || identity)(' ') };
      }
      return { bell: '請先輸入注音符號（數字請用數字鍵盤，或按 Shift 切換英文）' };
    }

    // 其他字元（標點、符號）：沒打完的注音刪除；組字區有內容時依序放進組字區，否則直接輸入
    this.discardPartial();
    const composing = this.syllables.length > 0;
    const prev = composing ? lastCharOf(this._splitText().before) : '';
    const punct = this.options.chinesePunct ? this.punct.convert(ch, prev || lastChar) : null;
    const sym = punct || ch;
    return composing ? this.insertLiteral(sym) : { commit: (this.options.width || identity)(sym) };
  }

  _key(name) {
    if (!this.isComposing()) return { passthrough: true };

    if (this.assoc) {
      if (name === 'Escape') {
        this.assoc = null;
        return {};
      }
      if (name === 'PageDown') {
        this.assoc.nextPage();
        return {};
      }
      if (name === 'PageUp') {
        this.assoc.prevPage();
        return {};
      }
      this.assoc = null;
    }

    const c = this.cand;
    if (c) {
      switch (name) {
        case 'Down':
          c.move(1);
          return {};
        case 'Up':
          c.move(-1);
          return {};
        case 'Right':
        case 'Tab':
          if (c.expanded) c.moveColumn(1);
          else c.expanded = true;
          return {};
        case 'Left':
          if (c.expanded) c.moveColumn(-1);
          else c.prevPage();
          return {};
        case 'PageDown':
          c.nextPage();
          return {};
        case 'PageUp':
          c.prevPage();
          return {};
        case 'Enter': {
          const item = c.current();
          if (item) this._select(item);
          return {};
        }
        case 'Escape':
        case 'Backspace':
          this.cand = null;
          return {};
        default:
          this.cand = null;
          return this._key(name);
      }
    }

    const p = this.partialText();
    const n = this.syllables.length;
    switch (name) {
      case 'Backspace':
        if (p) {
          if (this.partial.f) this.partial.f = '';
          else if (this.partial.m) this.partial.m = '';
          else this.partial.i = '';
        } else if (this.cursor > 0) {
          this._removeAt(this.cursor - 1);
          this.cursor--;
        }
        return {};
      case 'Delete':
        if (!p && this.cursor < n) this._removeAt(this.cursor);
        return {};
      case 'Left':
        if (p) return { bell: '請先完成目前的注音' };
        if (this.cursor > 0) this.cursor--;
        return {};
      case 'Right':
        if (p) return { bell: '請先完成目前的注音' };
        if (this.cursor < n) this.cursor++;
        return {};
      case 'Home':
        if (!p) this.cursor = 0;
        return {};
      case 'End':
        if (!p) this.cursor = n;
        return {};
      case 'Down':
        if (!p && n) this._openCandidates();
        return {};
      case 'Up':
        if (!p && n) this._cycleCandidate();
        return {};
      case 'Enter':
        return { commit: this.flush() };
      case 'Escape':
        this.reset(); // 微軟注音：Esc 清除整個組字區
        return {};
      case 'Tab':
        return { commit: this.flush(), passthrough: true };
      default:
        return {};
    }
  }

  // -------------------------------------------------------------------------
  _completeSyllable(reading) {
    if (!this.dict.has(reading)) return { bell: `查無此讀音：${reading}` };
    this._insertAt(this.cursor, reading);
    this.cursor++;
    this.partial = { i: '', m: '', f: '' };
    return this._checkLimit();
  }

  /**
   * 把數字、英文、符號依序放進組字區（游標處），按 Enter 才送出；沒打完的注音直接刪除（比照微軟注音）。
   * 全形模式由 options.width 轉換。回傳 {commit?}：組字區太長時自動送出最前面的詞。
   */
  insertLiteral(text) {
    this.discardPartial();
    const width = this.options.width || identity;
    let commit = '';
    for (const ch of width(text)) {
      this._insertAt(this.cursor, LIT + ch);
      this.cursor++;
      commit += this._checkLimit().commit || '';
    }
    return commit ? { commit } : {};
  }

  /** 刪除沒打完的注音（並關閉候選字、關聯詞視窗） */
  discardPartial() {
    this.partial = { i: '', m: '', f: '' };
    this.cand = null;
    this.assoc = null;
  }

  /** 切換成英文：刪除沒打完的注音，已組好的字留在組字區 */
  leaveChinese() {
    this.discardPartial();
  }

  /** 組字區太長時，自動送出最前面的詞 */
  _checkLimit() {
    const max = Math.max(4, this.options.maxSyllables | 0);
    let commit = '';
    while (this.syllables.length > max) {
      const first = this._walk()[0];
      const k = first.end;
      this._learnPins((p) => p.end <= k);
      this.syllables.splice(0, k);
      this.pins = this.pins
        .filter((p) => p.start >= k)
        .map((p) => ({ ...p, start: p.start - k, end: p.end - k }));
      this.cursor = Math.max(0, this.cursor - k);
      commit += first.text;
    }
    return commit ? { commit } : {};
  }

  _insertAt(k, reading) {
    this.syllables.splice(k, 0, reading);
    this.pins = this.pins
      .filter((p) => !(p.start < k && k < p.end))
      .map((p) => (p.start >= k ? { ...p, start: p.start + 1, end: p.end + 1 } : p));
  }

  _removeAt(k) {
    this.syllables.splice(k, 1);
    this.pins = this.pins
      .filter((p) => !(p.start <= k && k < p.end))
      .map((p) => (p.start > k ? { ...p, start: p.start - 1, end: p.end - 1 } : p));
  }

  _prefKey(key) {
    return 'zhuyin:' + key;
  }

  _lookup(i, j) {
    if (this._hasLiteral(i, j)) return j - i === 1 ? { text: this.syllables[i].slice(LIT.length), score: 0 } : null;
    for (const p of this.pins) {
      if (p.start === i && p.end === j) return { text: p.text, score: 0 };
      if (p.start < j && i < p.end) return null;
    }
    const key = this.syllables.slice(i, j).join('-');
    const entries = this.dict.get(key);
    if (!entries.length) return j - i === 1 ? { text: key, score: -100 } : null;
    const preferred = this.user.preferred(this._prefKey(key));
    return learnedScore(topEntry(entries, preferred), preferred, i, j, (a, b) => this._lookup(a, b), MAX_SPAN);
  }

  _walk() {
    return walk(this.syllables.length, (i, j) => this._lookup(i, j), MAX_SPAN) || [];
  }

  _hasLiteral(i, j) {
    for (let k = i; k < j; k++) if (isLiteral(this.syllables[k])) return true;
    return false;
  }

  /** 候選字的目標：游標後面那個字；游標在最後時為最後一個字 */
  _target() {
    const n = this.syllables.length;
    return this.cursor < n ? this.cursor : n - 1;
  }

  _candidateItems() {
    const n = this.syllables.length;
    if (!n) return [];
    const spans = [];
    if (this.cursor < n) {
      // 游標在中間：從游標開始的詞（長的在前）
      const s = this.cursor;
      for (let len = Math.min(MAX_SPAN, n - s); len >= 1; len--) spans.push([s, s + len]);
    } else {
      // 游標在最後：以最後一個字結尾的詞（長的在前）
      for (let len = Math.min(MAX_SPAN, n); len >= 1; len--) spans.push([n - len, n]);
    }
    const items = [];
    for (const [s, e] of spans) {
      if (this._hasLiteral(s, e)) continue; // 數字、英文沒有候選字
      const key = this.syllables.slice(s, e).join('-');
      const entries = applyPreference(this.dict.get(key), this.user.preferred(this._prefKey(key)));
      for (const en of entries) items.push({ text: en.text, start: s, end: e, key });
    }
    // 最後一個候選字：注音本身
    const t = this._target();
    const reading = this.syllables[t];
    if (isLiteral(reading)) return items;
    if (!items.some((i) => i.text === reading && i.end - i.start === 1)) {
      items.push({ text: reading, start: t, end: t + 1, key: reading, reading: true });
    }
    return items;
  }

  _openCandidates() {
    const items = this._candidateItems();
    this.cand = items.length ? new CandidateList(items, this.options.pageSize) : null;
  }

  _replacePin(start, end, text, learn = null) {
    this.pins = this.pins.filter((p) => !(p.start < end && start < p.end));
    this.pins.push({ start, end, text, learn });
  }

  /** 從候選窗選字 */
  _select(item, advance = true) {
    this._replacePin(item.start, item.end, item.text);
    if (!item.reading) this.user.pick(this._prefKey(item.key), item.text);
    this.cand = null;
    if (advance && this.cursor < this.syllables.length) this.cursor = item.end; // 選字後游標移到所選字詞後面
    if (this.options.associated && !item.reading && item.end === this.syllables.length) this._openAssoc(item);
  }

  /** 表格檢視（清單）選取第 index 個候選字 */
  selectAt(index) {
    const win = this.cand || this.assoc;
    const item = win && win.items[index];
    if (item && win === this.assoc) return this._selectAssoc(item);
    if (item) this._select(item);
    return {};
  }

  /** ↑：不開候選窗，直接換成下一個候選字 */
  _cycleCandidate() {
    const items = this._candidateItems();
    if (!items.length) return;
    const segs = this._walk();
    const t = this._target();
    const current = segs.find((seg) => seg.start <= t && t < seg.end);
    let idx = -1;
    if (current) idx = items.findIndex((it) => it.start === current.start && it.end === current.end && it.text === current.text);
    let next = items[(idx + 1) % items.length];
    if (idx === -1) {
      // 游標位於多字詞內部時，從候選清單挑出第一個會改變畫面的項目
      const pos = [];
      for (const seg of segs) {
        const chars = [...seg.text];
        if (chars.length === seg.end - seg.start) {
          for (let k = 0; k < chars.length; k++) pos[seg.start + k] = chars[k];
        }
      }
      const diff = items.find((it) => pos.slice(it.start, it.end).join('') !== it.text);
      if (diff) next = diff;
    }
    // 連按 ↑ 會經過很多候選字，送出時才學習最後選定的字
    this._replacePin(next.start, next.end, next.text, next.reading ? null : this._prefKey(next.key));
  }

  _openAssoc(item) {
    const nSel = item.end - item.start;
    const items = this.dict.associated(item.text, item.key).map(([phrase, key]) => ({
      text: phrase.slice(item.text.length),
      phrase,
      key,
      start: item.start,
      selEnd: item.end,
      rest: key.split('-').slice(nSel),
    }));
    this.assoc = items.length ? new CandidateList(items, this.options.pageSize, 'assoc') : null;
  }

  _selectAssoc(item) {
    const { start, selEnd, rest } = item;
    rest.forEach((syl, k) => this._insertAt(selEnd + k, syl));
    this._replacePin(start, selEnd + rest.length, item.phrase);
    this.user.pick(this._prefKey(item.key), item.phrase);
    if (this.cursor >= selEnd) this.cursor += rest.length;
    this.assoc = null;
    return this._checkLimit();
  }

  _learnPins(predicate = () => true) {
    for (const p of this.pins) if (p.learn && predicate(p)) this.user.pick(p.learn, p.text);
  }

  _splitText() {
    const segs = this._walk();
    const c = this.cursor;
    let before = '';
    let after = '';
    for (const s of segs) {
      if (s.end <= c) before += s.text;
      else if (s.start >= c) after += s.text;
      else {
        // 游標落在詞中間：依字數切開
        const chars = [...s.text];
        if (chars.length === s.end - s.start) {
          before += chars.slice(0, c - s.start).join('');
          after += chars.slice(c - s.start).join('');
        } else before += s.text;
      }
    }
    return { before, partial: this.partialText(), after };
  }

  /** 送出目前組字結果（整句轉換），並清空組字區 */
  flush() {
    const { before, partial, after } = this._splitText();
    this._learnPins();
    this.reset();
    return before + partial + after;
  }

  view() {
    const { before, partial, after } = this._splitText();
    const win = this.cand || this.assoc;
    const atEnd = this.cursor === this.syllables.length;
    return {
      preedit: before + partial + after,
      caret: atEnd ? null : (before + partial).length,
      anchor: before.length - (atEnd && !partial ? lastCharOf(before).length : 0), // 候選字視窗對齊的字
      candidates: win ? win.view() : null,
    };
  }
}

module.exports = { ZhuyinScheme, LAYOUT, TONES };

},
'engine/candidates.js': function (module, exports, require) {
'use strict';

const EXPANDED_COLUMNS = 5;

/** 分頁候選字清單，直式排列；可往右展開成表格，每一欄是一頁（與微軟注音相同） */
class CandidateList {
  /**
   * @param {Array<{text:string}>} items
   * @param {number} pageSize
   * @param {'normal'|'assoc'} kind normal：轉換候選字；assoc：關聯詞
   */
  constructor(items, pageSize, kind = 'normal') {
    this.items = items;
    this.pageSize = Math.max(1, pageSize | 0);
    this.index = 0;
    this.expanded = false;
    this.firstColumn = 0; // 展開時最左邊那一欄的頁碼
    this.kind = kind;
  }

  get length() {
    return this.items.length;
  }

  get page() {
    return Math.floor(this.index / this.pageSize);
  }

  get pageCount() {
    return Math.max(1, Math.ceil(this.items.length / this.pageSize));
  }

  pageItems() {
    const s = this.page * this.pageSize;
    return this.items.slice(s, s + this.pageSize);
  }

  /** 目前反白項目在本頁中的位置 */
  get highlight() {
    return this.index - this.page * this.pageSize;
  }

  current() {
    return this.items[this.index] || null;
  }

  /** 依本頁編號（0 起算）取得項目 */
  pick(k) {
    if (k < 0 || k >= this.pageSize) return null;
    return this.items[this.page * this.pageSize + k] || null;
  }

  move(delta) {
    const n = this.items.length;
    if (!n) return;
    this.index = (((this.index + delta) % n) + n) % n;
  }

  /** 展開時左右移動一欄（一頁），停在同一列；已經在最旁邊時不動 */
  moveColumn(delta) {
    const page = this.page + delta;
    if (page < 0 || page >= this.pageCount) return;
    this.index = Math.min(this.items.length - 1, this.index + delta * this.pageSize);
  }

  nextPage() {
    const pc = this.pageCount;
    if (pc <= 1) return;
    this.index = ((this.page + 1) % pc) * this.pageSize;
  }

  prevPage() {
    const pc = this.pageCount;
    if (pc <= 1) return;
    this.index = ((this.page - 1 + pc) % pc) * this.pageSize;
  }

  view() {
    const v = {
      base: this.page * this.pageSize,
      pageSize: this.pageSize,
      items: this.pageItems().map((i) => i.text),
      highlight: this.highlight,
      page: this.page,
      pageCount: this.pageCount,
      expanded: this.expanded,
      kind: this.kind,
    };
    if (this.expanded) {
      // 反白移出畫面時才捲動，其餘時候各欄位置不變
      this.firstColumn = Math.min(this.page, Math.max(this.firstColumn, this.page - EXPANDED_COLUMNS + 1));
      v.columns = [];
      for (let p = this.firstColumn; p < Math.min(this.pageCount, this.firstColumn + EXPANDED_COLUMNS); p++) {
        const base = p * this.pageSize;
        v.columns.push({ base, items: this.items.slice(base, base + this.pageSize).map((i) => i.text), active: p === this.page });
      }
    }
    return v;
  }
}

/** 取字串最後一個字元（以 code point 計） */
function lastCharOf(s) {
  if (!s) return '';
  const arr = [...s];
  return arr[arr.length - 1];
}

module.exports = { CandidateList, lastCharOf };

},
'engine/punctuation.js': function (module, exports, require) {
'use strict';
/**
 * 全形標點與全形字元對照。
 */

const ZHUYIN = {
  '<': '，',
  '>': '。',
  '?': '？',
  ':': '：',
  '"': '；',
  "'": '、',
  '[': '「',
  ']': '」',
  '{': '『',
  '}': '』',
  '!': '！',
  '(': '（',
  ')': '）',
  '~': '～',
};

const LETTER_BASED = {
  ',': '，',
  '.': '。',
  '?': '？',
  '!': '！',
  ':': '：',
  ';': '；',
  '\\': '、',
  '[': '「',
  ']': '」',
  '{': '『',
  '}': '』',
  '(': '（',
  ')': '）',
  '<': '《',
  '>': '》',
  '~': '～',
};

/** ` + 符號 → 全形符號；未列出的符號使用一般全形字元（U+FF01–FF5E） */
const SYMBOL_OVERRIDES = {
  "'": '、',
  ',': '，',
  '.': '。',
  ';': '；',
  '[': '「',
  ']': '」',
  '{': '『',
  '}': '』',
  '<': '《',
  '>': '》',
};

/** 一般全形轉換（全形模式用）：! – ~ → ！ – ～，空白 → 全形空白 */
function fullWidthChar(ch) {
  if (ch === ' ') return '　';
  const o = ch.length === 1 ? ch.charCodeAt(0) : 0;
  return o >= 0x21 && o <= 0x7e ? String.fromCharCode(o + 0xfee0) : ch;
}

function fullWidthText(text) {
  return text.replace(/[\x20-\x7e]/g, fullWidthChar);
}

/** ` + 符號 對應的全形符號 */
function symbolFullWidth(ch) {
  return Object.prototype.hasOwnProperty.call(SYMBOL_OVERRIDES, ch) ? SYMBOL_OVERRIDES[ch] : fullWidthChar(ch);
}

/**
 * 中文模式 Ctrl + 符號鍵 → 中文符號（依 Windows 11 微軟注音實測，另加 ～「」《》），一律放進組字區。
 * 不按 Ctrl 的符號為半形；設定 chinesePunct 開啟時才由 Punctuator 轉成中文標點。
 */
const CTRL_SYMBOLS = {
  ',': '，', '.': '。', ';': '；', "'": '、', '[': '【', ']': '】',
  '{': '｛', '}': '｝', ':': '：', '?': '？', '!': '！',
  '~': '～', '(': '「', ')': '」', '<': '《', '>': '》',
};
const EXTRA_CTRL_SYMBOLS = '@#$%^&*"'; // Ctrl+Shift+2～8、Ctrl+Shift+' → ＠＃＄％＾＆＊＂

/** @param {boolean} [extra] 是否包含 EXTRA_CTRL_SYMBOLS（設定 extraCtrl） */
function ctrlSymbol(ch, extra = true) {
  if (Object.prototype.hasOwnProperty.call(CTRL_SYMBOLS, ch)) return CTRL_SYMBOLS[ch];
  return extra && ch.length === 1 && EXTRA_CTRL_SYMBOLS.includes(ch) ? fullWidthChar(ch) : null;
}

class Punctuator {
  /** @param {'zhuyin'|'letters'} layout */
  constructor(layout) {
    this.table = layout === 'zhuyin' ? ZHUYIN : LETTER_BASED;
    this.quoteLayout = layout !== 'zhuyin';
    this.doubleOpen = false;
    this.singleOpen = false;
  }

  /**
   * 將按鍵轉為全形標點；不是標點則回傳 null。
   * lastChar：游標前一個已輸入的字元（用來判斷 3.14、1,000 這類數字）
   */
  convert(ch, lastChar) {
    if ((ch === '.' || ch === ',') && lastChar && /[0-9]/.test(lastChar)) return null;
    if (this.quoteLayout) {
      if (ch === '"') return (this.doubleOpen = !this.doubleOpen) ? '“' : '”';
      if (ch === "'") return (this.singleOpen = !this.singleOpen) ? '‘' : '’';
    }
    return Object.prototype.hasOwnProperty.call(this.table, ch) ? this.table[ch] : null;
  }
}

module.exports = { Punctuator, ZHUYIN, LETTER_BASED, fullWidthChar, fullWidthText, symbolFullWidth, ctrlSymbol };

},
'engine/pinyin.js': function (module, exports, require) {
'use strict';
/**
 * 拼音輸入（無聲調，輸出繁體），支援整句轉換、分段選字、聲母簡拼（例如 zgr → 中國人）
 *
 *  a–z      拼音（ü 可用 v 代替，例如 lv、nve）
 *  '        音節分隔（例如 xi'an）
 *  空白鍵    選擇反白的候選字（選好的字留在組字區，按 Enter 才送出）
 *  1–9      選擇候選字
 *  - =      上一頁／下一頁
 *  Enter    送出轉換後的中文
 *
 * 組字區有內容時，數字鍵盤的數字、符號、切換成英文後打的英文依序放進組字區（還沒轉換的拼音先轉成中文），
 * 按 Enter 才一起送出；切換成英文時，還沒轉換的拼音字母當成英文留在組字區。
 */

const { walk, applyPreference, learnedScore } = require('engine/dictionary.js');
const { CandidateList, lastCharOf } = require('engine/candidates.js');
const { Punctuator } = require('engine/punctuation.js');

const MAX_SPAN = 8;
const MAX_COMBOS = 3000;
const MAX_ITEMS = 600;
const MAX_RAW = 60; // 拼音字母數上限
const MAX_SEGS = 20; // 音節數上限
const identity = (t) => t;

class PinyinScheme {
  /**
   * @param {import('../dictionary').BopomofoDictionary} dict
   * @param {import('../dictionary').PinyinTable} table
   * @param {import('../dictionary').UserModel} user
   * @param {{pageSize:number, chinesePunct:boolean}} options
   */
  constructor(dict, table, user, options) {
    this.dict = dict;
    this.table = table;
    this.user = user;
    this.options = options;
    this.punct = new Punctuator('letters');
    this.reset();
  }

  get id() {
    return 'pinyin';
  }

  reset() {
    this.raw = '';
    this.parts = []; // 組字區中已轉換的部分 [{text, raw}]；raw 為拼音字母，數字、英文、符號等原樣字元為 null
    this.segs = [];
    this.cand = null;
    this._cache = new Map();
  }

  isComposing() {
    return this.raw.length > 0 || this.parts.length > 0;
  }

  handle(input) {
    return input.kind === 'char' ? this._char(input.ch, input.lastChar) : this._key(input.name);
  }

  // -------------------------------------------------------------------------
  _char(ch, lastChar) {
    // 中文模式只輸入中文：大寫字母（Caps Lock 或 Shift）一律當成小寫的拼音
    if (/^[A-Z]$/.test(ch)) ch = ch.toLowerCase();
    if (/^[a-z]$/.test(ch)) {
      const next = this.raw + ch;
      const segs = this.table.segment(next);
      // 不接受組不成拼音的字母（例如以 i、u、v 開頭），避免把英文字母當成結果送出
      if (segs.some((s) => s.kind === 'raw')) {
        return { bell: `「${next.replace(/'/g, '')}」不是有效的拼音` };
      }
      if (next.length > MAX_RAW || segs.length > MAX_SEGS) return { bell: '拼音過長，請先選字或按 Enter 送出' };
      this.raw = next;
      this._refresh();
      return {};
    }

    if (this.raw) {
      // 有還沒轉換的拼音（候選字視窗開著）：分隔、選字、翻頁
      if (ch === "'") {
        if (!this.raw.endsWith("'")) this.raw += "'";
        this._refresh();
        return {};
      }
      if (/^[1-9]$/.test(ch)) {
        const item = this.cand && this.cand.pick(Number(ch) - 1);
        return item ? this._select(item) : {};
      }
      if (ch === ' ') {
        const item = this.cand && this.cand.current();
        return item ? this._select(item) : { commit: this.flush() };
      }
      if (ch === '-') {
        if (this.cand) this.cand.prevPage();
        return {};
      }
      if (ch === '=') {
        if (this.cand) this.cand.nextPage();
        return {};
      }
      if (ch === '0') return {};
    } else if (this.parts.length && /^[0-9 ]$/.test(ch)) {
      // 組字區只剩轉換好的字與數字、英文（沒有候選字）：數字與空白依序放進組字區
      return this.insertLiteral(ch);
    }

    // 標點、符號：組字區有內容時（還沒轉換的拼音先轉成中文）依序放進組字區，否則直接輸入
    this._freeze();
    const composing = this.parts.length > 0;
    const prev = composing ? lastCharOf(this.parts.map((p) => p.text).join('')) : '';
    const punct = this.options.chinesePunct ? this.punct.convert(ch, prev || lastChar) : null;
    const sym = punct || ch;
    if (composing) return this.insertLiteral(sym);
    return { commit: (this.options.width || identity)(sym) };
  }

  _key(name) {
    if (!this.isComposing()) return { passthrough: true };
    switch (name) {
      case 'Backspace': {
        const last = this.parts[this.parts.length - 1];
        if (this.raw) {
          this.raw = this.raw.slice(0, -1);
          // 刪光拼音後，前面選好的字恢復成拼音
          if (!this.raw && last && last.raw) this.raw = this.parts.pop().raw;
        } else if (last) {
          this.parts.pop();
          if (last.raw) this.raw = last.raw; // 轉換好的字恢復成拼音；數字、英文直接刪除
        }
        if (!this.raw && !this.parts.length) this.reset();
        else this._refresh();
        return {};
      }
      case 'Enter':
        // 中文模式只輸入中文：Enter 送出轉換後的中文（不再送出英文字母）
        return { commit: this.flush() };
      case 'Escape':
        this.reset();
        return {};
      case 'Tab':
        if (!this.hasWindow()) return { commit: this.flush(), passthrough: true };
      // falls through：與注音相同，Tab 或 → 往右展開成表格，展開後 ←→ 換欄；↑↓ 移動反白
      case 'Right':
        if (this.cand) this.cand.expanded ? this.cand.moveColumn(1) : (this.cand.expanded = true);
        return {};
      case 'Left':
        if (this.cand) this.cand.expanded ? this.cand.moveColumn(-1) : this.cand.prevPage();
        return {};
      case 'Up':
        if (this.cand) this.cand.move(-1);
        return {};
      case 'Down':
        if (this.cand) this.cand.move(1);
        return {};
      case 'PageUp':
        if (this.cand) this.cand.prevPage();
        return {};
      case 'PageDown':
        if (this.cand) this.cand.nextPage();
        return {};
      default:
        return {};
    }
  }

  hasWindow() {
    return !!(this.cand && this.cand.length);
  }

  /** 表格檢視（清單）選取第 index 個候選字 */
  selectAt(index) {
    const item = this.cand && this.cand.items[index];
    return item ? this._select(item) : {};
  }

  // -------------------------------------------------------------------------
  _refresh() {
    this._cache = new Map();
    this.segs = this.table.segment(this.raw);
    this.cand = this.segs.length ? new CandidateList(this._buildCandidates(), this.options.pageSize) : null;
  }

  _prefKey(i, j) {
    const segs = this.segs.slice(i, j);
    if (segs.some((s) => s.kind !== 'full')) return null;
    return 'pinyin:' + segs.map((s) => s.text).join("'");
  }

  /** 第 i 到 j 個音節所有可能的詞（分數高到低） */
  _spanEntries(i, j) {
    const ck = i + ',' + j;
    if (this._cache.has(ck)) return this._cache.get(ck);
    const segs = this.segs.slice(i, j);
    let result = [];
    if (segs.some((s) => s.kind === 'raw')) {
      if (j - i === 1) result = [{ text: segs[0].text, score: -100 }];
    } else {
      const merged = new Map();
      const addAll = (entries) => {
        for (const e of entries) {
          const old = merged.get(e.text);
          if (old === undefined || e.score > old) merged.set(e.text, e.score);
        }
      };
      let combos = 1;
      for (const s of segs) combos *= s.options.length;
      if (combos <= MAX_COMBOS) {
        // 組合數少：直接列舉所有注音組合查表
        const rec = (k, key) => {
          if (k === segs.length) return addAll(this.dict.getToneless(key));
          for (const o of segs[k].options) rec(k + 1, k === 0 ? o : key + '-' + o);
        };
        rec(0, '');
      } else {
        // 組合數多（簡拼）：依第一個音節取出候選詞，再逐一比對其餘音節
        const sets = segs.map((s) => new Set(s.options));
        const len = segs.length;
        for (const first of segs[0].options) {
          for (const tk of this.dict.getTonelessByFirst(first)) {
            // 先用 '-' 的數量快速篩掉長度不符的讀音
            let dashes = 0;
            for (let p = tk.indexOf('-'); p >= 0 && dashes < len; p = tk.indexOf('-', p + 1)) dashes++;
            if (dashes !== len - 1) continue;
            const syls = tk.split('-');
            let ok = true;
            for (let k = 1; k < len && ok; k++) ok = sets[k].has(syls[k]);
            if (ok) addAll(this.dict.getToneless(tk));
          }
        }
      }
      for (const [text, score] of merged) result.push({ text, score });
      result.sort((a, b) => b.score - a.score);
      const pk = this._prefKey(i, j);
      if (pk) result = applyPreference(result, this.user.preferred(pk));
    }
    this._cache.set(ck, result);
    return result;
  }

  _lookupTop(i, j) {
    const list = this._spanEntries(i, j);
    if (!list.length) return null;
    // 學過的詞會被排在最前面；以最高分參與整句計算
    let max = -Infinity;
    for (const e of list) if (e.score > max) max = e.score;
    const top = list[0].score === max ? list[0] : { text: list[0].text, score: max };
    const pk = this._prefKey(i, j);
    return learnedScore(top, pk ? this.user.preferred(pk) : [], i, j, (a, b) => this._lookupTop(a, b), MAX_SPAN);
  }

  _sentence(n, start = 0) {
    const segs = walk(n - start, (i, j) => this._lookupTop(start + i, start + j), MAX_SPAN);
    return segs ? segs.map((s) => s.text).join('') : null;
  }

  _buildCandidates() {
    const n = this.segs.length;
    const items = [];
    const seen = new Set();
    const add = (text, count, inDict = true) => {
      const k = count + '|' + text;
      if (seen.has(k)) return;
      seen.add(k);
      items.push({ text, count, inDict });
    };
    if (n >= 2) {
      const s = this._sentence(n);
      if (s) {
        const direct = n <= MAX_SPAN && this._spanEntries(0, n).some((e) => e.text === s);
        add(s, n, direct);
      }
    }
    for (let len = Math.min(n, MAX_SPAN); len >= 1 && items.length < MAX_ITEMS; len--) {
      for (const e of this._spanEntries(0, len)) {
        add(e.text, len, true);
        if (items.length >= MAX_ITEMS) break;
      }
    }
    return items;
  }

  _select(item) {
    let end = this.segs[item.count - 1].end;
    while (this.raw[end] === "'") end++;
    const pk = item.inDict && item.count <= MAX_SPAN ? this._prefKey(0, item.count) : null;
    if (pk) this.user.pick(pk, item.text);
    this.parts.push({ text: item.text, raw: this.raw.slice(0, end) });
    this.raw = this.raw.slice(end);
    this._refresh(); // 選好的字留在組字區，按 Enter 才送出
    return this._checkLimit();
  }

  /** 還沒轉換的拼音轉成中文（採納目前反白的候選項目，其餘音節繼續整句轉換） */
  _convertRaw() {
    const n = this.segs.length;
    if (!n) return '';
    const item = this.cand && this.cand.current();
    if (!item) return this._sentence(n) || this.raw;
    const pk = item.inDict && item.count <= MAX_SPAN ? this._prefKey(0, item.count) : null;
    if (pk) this.user.pick(pk, item.text);
    if (item.count >= n) return item.text;
    return item.text + (this._sentence(n, item.count) || this.raw.slice(this.segs[item.count].start));
  }

  /** 送出整句轉換結果 */
  flush() {
    const out = this.parts.map((p) => p.text).join('') + this._convertRaw();
    this.reset();
    return out;
  }

  /** 還沒轉換的拼音轉成中文，留在組字區（Backspace 可以恢復成拼音） */
  _freeze() {
    if (!this.raw) return;
    const raw = this.raw;
    const converted = this._convertRaw();
    if (converted) this.parts.push({ text: converted, raw });
    this.raw = '';
    this._refresh();
  }

  /**
   * 把數字、英文、符號依序放進組字區，按 Enter 才送出（還沒轉換的拼音先轉成中文）。
   * 全形模式由 options.width 轉換。
   */
  insertLiteral(text) {
    this._freeze();
    const width = this.options.width || identity;
    for (const ch of width(text)) this.parts.push({ text: ch, raw: null });
    this._refresh();
    return this._checkLimit();
  }

  /** 組字區太長時，自動送出最前面選好的部分 */
  _checkLimit() {
    const max = Math.max(4, this.options.maxSyllables | 0);
    let commit = '';
    while (this.parts.length > 1 && this.parts.reduce((n, p) => n + [...p.text].length, 0) > max) {
      commit += this.parts.shift().text;
    }
    return commit ? { commit } : {};
  }

  /** 切換成英文：還沒轉換的拼音字母當成英文留在組字區（Backspace 一次刪一個字母） */
  leaveChinese() {
    const letters = this.raw.replace(/'/g, '');
    this.raw = '';
    for (const ch of letters) this.parts.push({ text: ch, raw: null });
    this._refresh();
  }

  view() {
    const done = this.parts.map((p) => p.text).join('');
    let pre = done + this.segs.map((s) => s.text).join("'");
    if (this.raw.endsWith("'")) pre += "'";
    return {
      preedit: pre,
      caret: null,
      anchor: done.length,
      candidates: this.cand && this.cand.length ? this.cand.view() : null,
    };
  }
}

module.exports = { PinyinScheme };

},
'engine/cangjie.js': function (module, exports, require) {
'use strict';
/**
 * 倉頡輸入（字碼來源：Unicode Unihan kCangjie），依常用度排序
 *
 *  a日 b月 c金 d木 e水 f火 g土 h竹 i戈 j十 k大 l中 m一
 *  n弓 o人 p心 q手 r口 s尸 t廿 u山 v女 w田 x難 y卜 z重
 *
 *  最多五碼；* 為萬用字元（例如 a*r）
 *  空白鍵：選擇反白的候選字；1–9：選字；- =：翻頁；Enter：送出組字區（有字碼時先選反白的字）
 *  選好的字留在組字區，符號、數字依序放進組字區
 */

const { applyPreference } = require('engine/dictionary.js');
const { CandidateList, lastCharOf } = require('engine/candidates.js');
const { Punctuator } = require('engine/punctuation.js');

const RADICALS = '日月金木水火土竹戈十大中一弓人心手口尸廿山女田難卜重';
const MAX_CODE = 5;
const MAX_PREFIX = 100;
const identity = (t) => t;

class CangjieScheme {
  /**
   * @param {import('../dictionary').CangjieDictionary} dict
   * @param {import('../dictionary').UserModel} user
   * @param {{pageSize:number, chinesePunct:boolean}} options
   */
  constructor(dict, user, options) {
    this.dict = dict;
    this.user = user;
    this.options = options;
    this.punct = new Punctuator('letters');
    this.reset();
  }

  get id() {
    return 'cangjie';
  }

  reset() {
    this.text = []; // 組字區中已選好的字與符號
    this.code = '';
    this.cand = null;
  }

  isComposing() {
    return this.code.length > 0 || this.text.length > 0;
  }

  handle(input) {
    return input.kind === 'char' ? this._char(input.ch, input.lastChar) : this._key(input.name);
  }

  _char(ch, lastChar) {
    // 中文模式只輸入中文：大寫字母（Caps Lock 或 Shift）一律當成小寫的倉頡碼
    if (/^[A-Z]$/.test(ch)) ch = ch.toLowerCase();
    if (/^[a-z]$/.test(ch)) {
      if (this.code.replace(/\*/g, '').length >= MAX_CODE) return { bell: '倉頡碼最多五碼' };
      this.code += ch;
      this._refresh();
      return {};
    }
    if (this.code) {
      if (ch === '*') {
        if (!this.code.endsWith('*')) this.code += '*';
        this._refresh();
        return {};
      }
      if (/^[1-9]$/.test(ch)) {
        const item = this.cand && this.cand.pick(Number(ch) - 1);
        return item ? this._select(item) : {};
      }
      if (ch === ' ') {
        const item = this.cand && this.cand.current();
        return item ? this._select(item) : { bell: '查無此字碼' };
      }
      if (ch === '-') {
        if (this.cand) this.cand.prevPage();
        return {};
      }
      if (ch === '=') {
        if (this.cand) this.cand.nextPage();
        return {};
      }
      if (ch === '0') return {};
    }
    // 其他字元（標點、數字）：組字區有內容時依序放進組字區，否則直接輸入
    this._settle();
    const punct = this.options.chinesePunct ? this.punct.convert(ch, lastCharOf(this.text.join('')) || lastChar) : null;
    const sym = punct || ch;
    return this.text.length ? this.insertLiteral(sym) : { commit: (this.options.width || identity)(sym) };
  }

  _key(name) {
    if (!this.isComposing()) return { passthrough: true };
    switch (name) {
      case 'Backspace':
        if (this.code) {
          this.code = this.code.slice(0, -1);
          if (this.code) this._refresh();
          else this.cand = null;
        } else this.text.pop();
        return {};
      case 'Enter':
        return { commit: this.flush() };
      case 'Escape':
        this.reset();
        return {};
      case 'Tab':
        if (!this.hasWindow()) return { commit: this.flush(), passthrough: true };
      // falls through：與注音相同，Tab 或 → 往右展開成表格，展開後 ←→ 換欄；↑↓ 移動反白
      case 'Right':
        if (this.cand) this.cand.expanded ? this.cand.moveColumn(1) : (this.cand.expanded = true);
        return {};
      case 'Left':
        if (this.cand) this.cand.expanded ? this.cand.moveColumn(-1) : this.cand.prevPage();
        return {};
      case 'Up':
        if (this.cand) this.cand.move(-1);
        return {};
      case 'Down':
        if (this.cand) this.cand.move(1);
        return {};
      case 'PageUp':
        if (this.cand) this.cand.prevPage();
        return {};
      case 'PageDown':
        if (this.cand) this.cand.nextPage();
        return {};
      default:
        return {};
    }
  }

  hasWindow() {
    return !!(this.cand && this.cand.length);
  }

  /** 表格檢視（清單）選取第 index 個候選字 */
  selectAt(index) {
    const item = this.cand && this.cand.items[index];
    return item ? this._select(item) : {};
  }

  _lookup() {
    const code = this.code;
    if (code.includes('*')) return this.dict.wildcard(code).map((text) => ({ text }));
    const exact = applyPreference(
      this.dict.exact(code).map((text) => ({ text })),
      this.user.preferred('cangjie:' + code)
    );
    const more = code.length < MAX_CODE ? this.dict.prefix(code, MAX_PREFIX).map((text) => ({ text })) : [];
    return exact.concat(more.map((e) => ({ ...e, prefix: true })));
  }

  _refresh() {
    this.cand = new CandidateList(this._lookup(), this.options.pageSize);
  }

  _learn(item) {
    if (!this.code.includes('*') && !item.prefix) this.user.pick('cangjie:' + this.code, item.text);
  }

  _select(item) {
    this._learn(item);
    this.text.push(item.text); // 選好的字留在組字區，按 Enter 才送出
    this.code = '';
    this.cand = null;
    return this._checkLimit();
  }

  /** 有候選字的字碼先選反白的字，查不到字的字碼刪掉 */
  _settle() {
    const item = this.code && this.cand && this.cand.current();
    if (item) {
      this._learn(item);
      this.text.push(item.text);
    }
    this.code = '';
    this.cand = null;
  }

  _checkLimit() {
    const max = Math.max(4, this.options.maxSyllables | 0);
    const commit = this.text.splice(0, Math.max(0, this.text.length - max)).join('');
    return commit ? { commit } : {};
  }

  /** 送出組字區（有字碼時加上反白的候選字；沒有候選字則捨棄字碼） */
  flush() {
    this._settle();
    const out = this.text.join('');
    this.reset();
    return out;
  }

  /** 把數字、英文、符號依序放進組字區 */
  insertLiteral(text) {
    this._settle();
    this.text.push(...(this.options.width || identity)(text));
    return this._checkLimit();
  }

  /** 切換成英文：刪除沒打完的倉頡碼，已選好的字留在組字區 */
  leaveChinese() {
    this.code = '';
    this.cand = null;
  }

  view() {
    const done = this.text.join('');
    const pre = done + [...this.code].map((c) => (c === '*' ? '＊' : RADICALS[c.charCodeAt(0) - 97])).join('');
    return {
      preedit: pre,
      caret: null,
      anchor: done.length,
      candidates: this.cand && this.cand.length ? this.cand.view() : null,
    };
  }
}

module.exports = { CangjieScheme, RADICALS };

},
'engine/special.js': function (module, exports, require) {
'use strict';
/**
 * ` 開頭的特殊輸入（與微軟注音相同）
 *
 *   ` + 符號鍵             → 對應的全形符號（例如 `, → ，）
 *   ` + U + 十六進位 + 空白  → Unicode 字元（例如 `U4e00 空白 → 一）
 *   ` + B + 四位十六進位     → Big5 字元（例如 `BA440 → 一）
 *   Backspace 刪除、Esc 取消
 */

const { symbolFullWidth } = require('engine/punctuation.js');

const HEX = /^[0-9a-fA-F]$/;

class SpecialInput {
  /** @param {(code: string) => string|null} big5Lookup 四位 Big5 碼 → 字元 */
  constructor(big5Lookup) {
    this.buf = null; // null：未啟用；否則為目前輸入（以 ` 開頭）
    this.big5Lookup = big5Lookup || (() => null);
  }

  get active() {
    return this.buf !== null;
  }

  start() {
    this.buf = '`';
  }

  cancel() {
    this.buf = null;
  }

  /** input: {kind:'char', ch} 或 {kind:'key', name}；回傳 {commit?, bell?} */
  handle(input) {
    if (!this.active) return {};
    if (input.kind === 'key') {
      if (input.name === 'Escape') this.cancel();
      else if (input.name === 'Backspace') this.buf = this.buf.slice(0, -1) || null;
      else if (input.name === 'Enter') {
        if (this.buf.startsWith('`U')) return this._finishUnicode();
        if (this.buf.startsWith('`B')) return { bell: 'Big5 碼需要四位十六進位數字（按 Esc 取消）' };
        this.cancel();
        return { commit: '`' };
      }
      return {};
    }
    const ch = input.ch;
    if (this.buf === '`') {
      if (ch === 'u' || ch === 'U') {
        this.buf = '`U';
        return {};
      }
      if (ch === 'b' || ch === 'B') {
        this.buf = '`B';
        return {};
      }
      this.cancel();
      if (ch === ' ') return { commit: '`' };
      return { commit: symbolFullWidth(ch) };
    }
    if (this.buf.startsWith('`U')) {
      if (ch === ' ') return this._finishUnicode();
      if (HEX.test(ch) && this.buf.length < 8) {
        this.buf += ch;
        return {};
      }
      return { bell: 'Unicode 碼只能輸入十六進位數字，按空白鍵送出' };
    }
    if (this.buf.startsWith('`B')) {
      if (HEX.test(ch)) {
        this.buf += ch;
        if (this.buf.length === 6) return this._finishBig5();
        return {};
      }
      return { bell: 'Big5 碼只能輸入四位十六進位數字' };
    }
    return {};
  }

  _finishUnicode() {
    const digits = this.buf.slice(2);
    this.cancel();
    const cp = parseInt(digits, 16);
    if (digits && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff)) {
      return { commit: String.fromCodePoint(cp) };
    }
    return { bell: '不是有效的 Unicode 碼：' + (digits || '（空白）') };
  }

  _finishBig5() {
    const digits = this.buf.slice(2);
    this.cancel();
    const ch = this.big5Lookup(digits);
    return ch ? { commit: ch } : { bell: '不是有效的 Big5 碼：' + digits };
  }

  view() {
    return { preedit: this.buf || '', caret: null, candidates: null };
  }
}

/**
 * Big5 對照表：data/big5.txt 每行「首位元組（兩位十六進位）<TAB>157 個字元」，
 * 依序對應次位元組 40–7E、A1–FE；U+FFFD 代表未定義。
 */
class Big5Table {
  constructor(text) {
    this.rows = new Map();
    for (const line of text.split('\n')) {
      const tab = line.indexOf('\t');
      if (tab > 0) this.rows.set(parseInt(line.slice(0, tab), 16), [...line.slice(tab + 1).replace(/\r$/, '')]);
    }
  }

  lookup(code) {
    if (!/^[0-9a-fA-F]{4}$/.test(code)) return null;
    const lead = parseInt(code.slice(0, 2), 16);
    const trail = parseInt(code.slice(2), 16);
    const row = this.rows.get(lead);
    let idx = -1;
    if (trail >= 0x40 && trail <= 0x7e) idx = trail - 0x40;
    else if (trail >= 0xa1 && trail <= 0xfe) idx = 63 + trail - 0xa1;
    const ch = row && idx >= 0 ? row[idx] : null;
    return ch && ch !== '�' ? ch : null;
  }
}

module.exports = { SpecialInput, Big5Table };

},
'content/taps.js': function (module, exports, require) {
'use strict';
/**
 * 辨認「單按／按兩下 Shift、按兩下 Ctrl」。
 *
 * 經遠端桌面（VNC／RDP）操作時，連線程式會在按鍵前後自動放開、按回 Shift，不能當成使用者按的 Shift：
 *   - Shift+Tab 會變成「放開 Shift、按下 Tab、按回 Shift」，全部發生在同一瞬間
 *   - 快速打字時，字與字之間會夾雜自動補上的 Shift
 * 所以放開 Shift 後先等 CONFIRM_MS 才切換，25 毫秒內緊接著其他按鍵或又按回 Shift 時不算；
 * 打完字 TYPING_GUARD_MS 內按下的 Shift 也不算。
 */
const TAP_MS = 1000; // 按住超過這個時間不算單按
const CONFIRM_MS = 80;
const FAKE_GAP_MS = 25;
const DOUBLE_MS = 400;
const TYPING_GUARD_MS = 200;
const HELD_MS = 1000;

class TapDetector {
  /**
   * @param {{onTap:(key:'Shift'|'Control')=>void, onDouble:(key:'Shift'|'Control')=>void, onIgnored?:()=>void,
   *   setTimer?:Function, clearTimer?:Function}} o  onTap：確認後的單按；onDouble：按兩下
   */
  constructor(o) {
    this.o = o;
    this.setTimer = o.setTimer || ((f, ms) => setTimeout(f, ms));
    this.clearTimer = o.clearTimer || ((t) => clearTimeout(t));
    this.lastTyped = -Infinity;
    this.reset();
  }

  reset() {
    if (this.pending) this.clearTimer(this.pending.timer);
    this.pending = null; // 已放開、等待確認的單按
    this.down = null; // {key, code, time, guarded}
    this.held = new Map(); // 按著的其他鍵 → 最後一次 keydown 的時間
    this.lastUp = { key: '', time: 0 };
    this.prev = null; // 上一次完成的單按 {key, time}
  }

  _settle(confirm) {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.clearTimer(p.timer);
    if (confirm) this.o.onTap(p.key);
  }

  /** 每個 keydown 都要呼叫；e 需要 key、code、timeStamp、repeat、ctrlKey、shiftKey、altKey、metaKey */
  keydown(e) {
    const t = e.timeStamp;
    if (e.key === 'Shift' || e.key === 'Control') {
      if (e.repeat || (this.down && this.down.code === e.code)) return; // 按住不放的自動重複
      // 放開後立刻又按下：自動重複或遠端桌面按回的 Shift，之後放開也不算單按
      const bounced = this.lastUp.key === e.key && t - this.lastUp.time <= FAKE_GAP_MS;
      this._settle(!bounced);
      const other = e.key === 'Shift' ? e.ctrlKey : e.shiftKey;
      // 網頁移除輸入框時可能漏收 keyup：超過 HELD_MS 沒有動靜的按鍵視為已放開
      for (const [code, at] of this.held) if (t - at > HELD_MS) this.held.delete(code);
      const clean = !bounced && !this.down && !this.held.size && !other && !e.altKey && !e.metaKey;
      this.down = { key: e.key, code: e.code, time: t, clean, guarded: t - this.lastTyped < TYPING_GUARD_MS };
      return;
    }
    if (this.down) this.down.clean = false;
    this.prev = null;
    if (this.pending) this._settle(t - this.pending.time > FAKE_GAP_MS);
    this.held.set(e.code, t);
    if (!e.ctrlKey && !e.altKey && !e.metaKey) this.lastTyped = t;
  }

  keyup(e) {
    const t = e.timeStamp;
    if (e.key !== 'Shift' && e.key !== 'Control') {
      this.held.delete(e.code);
      return;
    }
    const d = this.down;
    if (!d || d.code !== e.code) return;
    this.down = null;
    this.lastUp = { key: d.key, time: t };
    if (!d.clean || t - d.time > TAP_MS) {
      this.prev = null;
      return;
    }
    if (d.guarded) {
      this.prev = null;
      if (this.o.onIgnored) this.o.onIgnored(d.key);
      return;
    }
    if (this.prev && this.prev.key === d.key && t - this.prev.time <= DOUBLE_MS) {
      this.prev = null;
      this.o.onDouble(d.key);
      return;
    }
    this.prev = { key: d.key, time: t };
    this.pending = { key: d.key, time: t, timer: this.setTimer(() => this._settle(true), CONFIRM_MS) };
  }

  /** 滑鼠操作（例如 Shift+點選）：按著的 Shift 不算單按 */
  mouse() {
    if (this.down) this.down.clean = false;
    this.prev = null;
  }
}

module.exports = { TapDetector };

},
'content/overlay.js': function (module, exports, require) {
'use strict';
/**
 * 組字內容、候選字視窗與模式標籤。放在自己的 shadow root 裡，不會更動網頁編輯器的內容。
 * 樣式全部以 element.style 設定：網頁的 CSP 可能禁止 <style>，但不會限制這種方式。
 *
 * 外觀比照微軟注音：組字內容顯示在游標處並加上虛線底線，直式候選字視窗貼在要選的字下方。
 */
const { isField } = require('content/editable.js');
const { draw, preedit, charRect, signature, make } = require('content/inline.js');

const LIGHT = { bg: '#ffffff', fg: '#111111', dim: '#5f6368', line: '#cccccc', foot: '#f2f2f2', hi: '#9bc9ef', hiFg: '#000000', on: '#0f6cbd' };
const DARK = { bg: '#2b2b2b', fg: '#f5f5f5', dim: '#b0b0b0', line: '#4a4a4a', foot: '#1f1f1f', hi: '#1f5f99', hiFg: '#ffffff', on: '#2b7cd3' };
const FONT = '"Noto Sans CJK TC","Noto Sans TC","WenQuanYi Micro Hei","AR PL UMing TW","Droid Sans Fallback",sans-serif';
const GAP = 2;

/** 輸入框 target 後面看得到的底色，回傳 {bg, fg}；網頁終端機的底色在別的圖層，不是輸入框的上層元素 */
function colorsBehind(target, { left, top, height }) {
  for (const el of document.elementsFromPoint(left, top + height / 2)) {
    if (el === target) continue; // 終端機的輸入框是透明的
    const bg = getComputedStyle(el).backgroundColor;
    const m = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(bg);
    if (m) return { bg, fg: 0.3 * m[1] + 0.59 * m[2] + 0.11 * m[3] < 128 ? '#ffffff' : '#000000' };
  }
  return null;
}

class Overlay {
  constructor() {
    this.host = null;
    this.hint = '';
    this.hintTimer = null;
    this.last = null; // 上一次 render 的內容，捲動、改變大小時重畫用
    this.sig = '';
    this.dark = window.matchMedia('(prefers-color-scheme: dark)');
  }

  get c() {
    return this.dark.matches ? DARK : LIGHT;
  }

  _ensure(target) {
    if (!this.host) {
      this.host = document.createElement('div');
      const s = this.host.style;
      s.setProperty('all', 'initial', 'important');
      for (const [k, v] of Object.entries({
        position: 'fixed', left: '0', top: '0', width: '0', height: '0',
        'z-index': '2147483647', 'pointer-events': 'none', display: 'block',
      })) s.setProperty(k, v, 'important');
      this.root = this.host.attachShadow({ mode: 'open' });
      this.ink = make('div', { position: 'absolute', left: '0', top: '0', userSelect: 'none' });
      const win = {
        position: 'absolute', display: 'none', pointerEvents: 'auto', boxSizing: 'border-box', width: 'max-content',
        fontFamily: FONT, whiteSpace: 'nowrap', userSelect: 'none', cursor: 'default',
      };
      this.badge = make('div', { ...win, borderRadius: '4px', overflow: 'hidden', fontSize: '13px', lineHeight: '22px', cursor: 'pointer', opacity: '.92' });
      this.panel = make('div', { ...win, borderRadius: '4px', overflow: 'hidden', boxShadow: '0 4px 12px rgba(0,0,0,.25)', lineHeight: '1.45' });
      this.note = make('div', { ...win, pointerEvents: 'none', borderRadius: '4px', padding: '1px 8px', fontSize: '15px', lineHeight: '1.5', color: '#fff', background: 'rgba(32,32,32,.92)' });
      this.root.append(this.ink, this.badge, this.panel, this.note);
    }
    // 對話框（showModal）與全螢幕元素在最上層，標籤必須放在裡面才看得到
    let parent = document.fullscreenElement || document.documentElement;
    for (let n = target; n; n = n.parentNode || n.host) {
      if (n.localName === 'dialog' && n.open) {
        parent = n;
        break;
      }
    }
    if (parent && isField(parent)) parent = document.documentElement;
    if (this.host.parentNode !== parent) parent.appendChild(this.host);
  }

  /** 事件是否發生在本套件的畫面上；是的話回傳 {action, value}（沒有動作時 action 為空） */
  hit(e) {
    if (!this.host) return null;
    const path = e.composedPath();
    if (!path.includes(this.host)) return null;
    for (const n of path) {
      if (n === this.host) break;
      if (n.dataset && n.dataset.action) return { action: n.dataset.action, value: n.dataset.value };
    }
    return { action: '' };
  }

  hide() {
    this.last = null;
    if (!this.host) return;
    this.ink.textContent = '';
    for (const el of [this.panel, this.badge, this.note]) el.style.display = 'none';
  }

  /** 短暫顯示提示訊息 */
  flash(text, redraw) {
    clearTimeout(this.hintTimer);
    this.hint = text;
    this.hintTimer = setTimeout(() => {
      this.hint = '';
      redraw();
    }, 1200);
  }

  /**
   * v：{preedit, caret, anchor, candidates}；m：{chinese, label, fullWidth, showBadge, fontSize, inline}
   */
  render(target, v, m) {
    this._ensure(target);
    this.last = [target, v, m];
    this.sig = signature(target);
    this.ink.textContent = '';
    this.panel.style.display = this.note.style.display = 'none';
    // 上層元素有 transform 時 fixed 不是以視窗為準，量出偏移量再扣掉
    const o = this.host.getBoundingClientRect();
    this.at = (el, x, y) => {
      el.style.left = x - o.left + 'px';
      el.style.top = y - o.top + 'px';
    };
    this._drawBadge(m);
    this._placeBadge(target);
    if (!v.preedit && !v.candidates && !this.hint) return;

    const ink = this._ink(target, v, m);
    const base = ink.line;
    if (v.candidates) this._window(v, m, ink);
    if (this.hint) {
      this.note.textContent = this.hint;
      this.note.style.display = 'block';
      const n = this.note.getBoundingClientRect();
      const { x, y } = this._beside(base, n);
      const p = this.panel.getBoundingClientRect();
      // 候選字視窗已經佔用那一側時，提示放在另一側
      const clash = v.candidates && y < p.bottom && y + n.height > p.top;
      this.at(this.note, x, clash ? (p.top >= base.bottom ? base.top - n.height - GAP : base.bottom + GAP) : y);
    }
  }

  /** 顯示組字內容，回傳 {line：候選字視窗要貼著的字或行, font} */
  _ink(target, v, m) {
    const anchor = v.anchor === undefined || v.anchor === null ? v.preedit.length : v.anchor;
    const art = m.inline ? draw(this.ink, target, v) : null;
    if (art) art.put(this.at);
    if (art && !art.shown()) art.layer.remove();
    else if (art) {
      if (!v.preedit) art.layer.style.visibility = 'hidden'; // 只是要知道游標在哪裡
      this._blink(art.p.beam);
      const r = charRect(art.p, anchor);
      return { line: { left: r.left, top: r.top - 1, bottom: r.bottom + 2, right: r.right } };
    }
    // 網頁終端機、量不到游標或設定關閉時：自己的組字框
    const host = this._visible(target);
    const c = (host.small && colorsBehind(target, host.r)) || this.c;
    if (!v.preedit) return { line: { left: host.r.left, right: host.r.left, top: host.r.top, bottom: host.small ? host.r.bottom : host.r.top } };
    const size = host.small && host.r.height >= 12 ? Math.min(m.fontSize, host.r.height * 0.8) : m.fontSize;
    const box = make('div', {
      position: 'absolute', boxSizing: 'border-box', width: 'max-content', maxWidth: '90vw', fontFamily: FONT, fontSize: size + 'px',
      lineHeight: host.small ? Math.max(host.r.height, size * 1.2) + 'px' : '1.5', whiteSpace: 'pre-wrap', wordBreak: 'break-all',
      background: c.bg, color: c.fg, ...(host.small ? {} : { border: '1px solid ' + c.line, borderRadius: '4px', padding: '2px 8px' }),
    });
    const p = preedit(v, c.fg);
    box.append(p.wrap);
    this.ink.append(box);
    const b = box.getBoundingClientRect();
    const vw = this._vw();
    const x = Math.max(4, Math.min(host.r.left, vw - b.width - 4));
    let y = host.r.top;
    if (!host.small) {
      y = host.r.top - b.height - 6;
      if (y < 4) y = host.r.bottom + 6;
      if (y + b.height > window.innerHeight - 4) y = Math.max(4, Math.min(host.r.bottom, window.innerHeight) - b.height - 40);
    }
    this.at(box, x, y);
    this._blink(p.beam);
    const r = charRect(p, anchor);
    const f = box.getBoundingClientRect();
    return { line: { left: r.left, right: r.right, top: host.small ? r.top - 1 : f.top, bottom: host.small ? r.bottom + 1 : f.bottom } };
  }

  _blink(beam) {
    if (beam.animate) beam.animate([{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0, offset: 0.5 }, { opacity: 0 }], { duration: 1060, iterations: Infinity });
  }

  _vw() {
    return document.documentElement.clientWidth || window.innerWidth;
  }

  /**
   * 組字框要對齊的位置。網頁終端機（xterm.js）的輸入框很小，但會跟著游標移動：看得到就直接對齊它（small）；
   * 藏在畫面外時改用看得到的上層元素。
   */
  _visible(target) {
    const vw = this._vw();
    const vh = window.innerHeight;
    for (let n = target; n; n = n.parentElement || (n.getRootNode() || {}).host) {
      const b = n.getBoundingClientRect();
      const small = n === target && (b.width < 40 || b.height < 12);
      const big = n === target ? b.width >= 1 && b.height >= 1 : b.width >= 40 && b.height >= 12;
      if (big && b.right > 0 && b.bottom > 0 && b.left < vw && b.top < vh) return { r: b, small };
    }
    return { r: target.getBoundingClientRect(), small: false };
  }

  /** 尺寸為 box 的視窗貼著 line 擺放：優先放下面，放不下時放上面 */
  _beside(line, box) {
    const vw = this._vw();
    const vh = window.innerHeight;
    let x = Math.max(4, Math.min(line.left, vw - box.width - 4));
    let y = line.bottom + GAP;
    if (y + box.height > vh - 4) {
      y = line.top - box.height - GAP;
      if (y < 4) {
        // 上下都放不下：靠邊並移到字的右邊（右邊沒位置則左邊），不要遮住正在打的字
        y = Math.max(4, vh - box.height - 4);
        const right = line.right + 8;
        x = right + box.width <= vw - 4 ? right : Math.max(4, line.left - box.width - 8);
      }
    }
    return { x, y };
  }

  _window(v, m, ink) {
    const { panel, c } = this;
    Object.assign(panel.style, {
      display: 'block', fontSize: m.fontSize + 'px', background: c.bg, color: c.fg, border: '1px solid ' + c.line,
      maxWidth: this._vw() - 8 + 'px',
    });
    panel.textContent = '';
    panel.append(...this._list(v.candidates, false));
    let box = panel.getBoundingClientRect();
    if (box.height > window.innerHeight - 8) {
      // 視窗太矮（例如很小的 iframe）：改成橫排
      panel.textContent = '';
      panel.append(...this._list(v.candidates, true));
      box = panel.getBoundingClientRect();
    }
    const { x, y } = this._beside(ink.line, box);
    this.at(panel, x, y);
  }

  /** 候選字清單與底部的列；flat 為橫排 */
  _list(cand, flat) {
    const { c } = this;
    const assoc = cand.kind === 'assoc';
    const columns = cand.columns || [{ base: cand.base, items: cand.items, active: true }];
    const body = make('div', { display: 'flex', flexWrap: flat ? 'wrap' : 'nowrap', overflow: 'hidden' });
    body.dataset.role = 'candidates';
    for (const col of columns) {
      const box = make('div', {
        display: flat ? 'flex' : 'block', flexWrap: 'wrap', minWidth: flat || columns.length > 1 ? '0' : '6.5em', flex: columns.length > 1 ? '0 0 auto' : '1',
      });
      col.items.forEach((text, i) => {
        const on = col.active && i === cand.highlight && !assoc;
        const item = make('div', {
          display: 'flex', alignItems: 'baseline', padding: flat ? '1px 8px' : '1px 14px 1px 10px', cursor: 'pointer',
          background: on ? c.hi : 'transparent', color: on ? c.hiFg : c.fg,
        });
        item.dataset.action = 'pick';
        item.dataset.value = String(col.base + i);
        // 展開時只有反白那一欄可以用數字鍵選，所以只有那一欄有編號
        item.append(
          make('span', { fontSize: '.72em', width: '1.6em', flex: 'none', color: on ? c.hiFg : c.dim, visibility: col.active ? 'visible' : 'hidden' }, String(i + 1)),
          make('span', {}, text)
        );
        box.append(item);
      });
      body.append(box);
    }
    const foot = make('div', {
      display: 'flex', alignItems: 'center', gap: '2px', minHeight: '22px', padding: '0 4px 0 8px', fontSize: '13px',
      color: c.dim, background: c.foot, borderTop: '1px solid ' + c.line,
    });
    const btn = (text, action, title) => {
      const b = make('span', { cursor: 'pointer', padding: '0 6px' }, text);
      b.dataset.action = action;
      b.title = title;
      return b;
    };
    if (assoc) foot.append(make('span', {}, 'Shift + 數字鍵'));
    if (cand.pageCount > 1) {
      foot.append(btn('◀', 'prev', '上一頁'), make('span', {}, `${cand.page + 1}/${cand.pageCount}`), btn('▶', 'next', '下一頁（空白鍵）'));
    }
    if (!assoc) {
      const b = btn('', 'expand', cand.columns ? '收合' : '展開（Tab 或 →）');
      Object.assign(b.style, { marginLeft: 'auto', padding: '0 4px', lineHeight: '1' });
      b.append(make('span', {
        display: 'inline-block', border: '1px solid ' + c.dim, borderRadius: '2px', padding: '0 3px', fontSize: '10px', lineHeight: '12px', pointerEvents: 'none',
      }, cand.columns ? '←' : '→'));
      foot.append(b);
    }
    return [body, foot];
  }

  _drawBadge(m) {
    const { c } = this;
    this.badge.textContent = '';
    Object.assign(this.badge.style, {
      display: m.showBadge ? 'flex' : 'none', background: c.bg, color: c.fg, border: '1px solid ' + c.line,
    });
    if (!m.showBadge) return;
    const seg = (text, action, title, style) => {
      const b = make('span', { padding: '0 7px', borderLeft: '1px solid ' + c.line, ...style }, text);
      b.dataset.action = action;
      b.title = title;
      this.badge.append(b);
    };
    seg(m.chinese ? '中' : '英', 'toggle', '切換中／英', {
      borderLeft: 'none', color: '#fff', background: m.chinese ? c.on : '#6b7280',
    });
    seg(m.label, 'cycle', '切換輸入法', m.chinese ? {} : { color: c.dim });
    seg(m.fullWidth ? '全' : '半', 'width', '切換全形／半形', {});
    seg('⚙', 'options', '設定', {});
  }

  _placeBadge(target) {
    if (this.badge.style.display === 'none') return;
    const { r } = this._visible(target);
    const b = this.badge.getBoundingClientRect();
    const x = this._vw() - b.width - 12;
    let y = window.innerHeight - b.height - 12;
    // 視窗較窄時右下角可能就是輸入框或旁邊的送出按鈕：改放在輸入框上方
    if (x < r.right + 90 && y < r.bottom + 60 && r.top - b.height - 6 > 4) y = Math.min(y, r.top - b.height - 22);
    this.at(this.badge, x, y);
  }

  /** 捲動、改變大小或網頁搬動輸入框後重新擺放；位置沒變時不重畫（游標才會正常閃爍） */
  place(target, force) {
    if (!this.host || !this.last || this.last[0] !== target) return;
    if (force || signature(target) !== this.sig) this.render(...this.last);
  }
}

module.exports = { Overlay };

},
'content/editable.js': function (module, exports, require) {
'use strict';
/** 找出可輸入的元素，以及把文字送進去 */

const TEXT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email', '']);

const isField = (el) => el.localName === 'textarea' || el.localName === 'input';

/** el 是可以輸入中文的元素時回傳輸入區（contenteditable 回傳最外層），否則回傳 null */
function editableOf(el) {
  if (!el || el.nodeType !== 1) return null;
  if (isField(el)) {
    if (el.disabled || el.readOnly) return null;
    if (el.localName === 'input' && !TEXT_TYPES.has((el.getAttribute('type') || '').toLowerCase())) {
      // type 屬性無效時瀏覽器當成 text；password、number 等不處理
      return el.type === 'text' ? el : null;
    }
    return el;
  }
  const doc = el.ownerDocument;
  if (doc.designMode === 'on') return doc.body;
  if (!el.isContentEditable) return null;
  while (el.parentElement && el.parentElement.isContentEditable) el = el.parentElement;
  return el;
}

/** 目前焦點所在的元素（深入 open 的 shadow root） */
function deepActive() {
  let el = document.activeElement;
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
  return el;
}

/** 游標前一個字元（判斷 3.14 這類數字用） */
function charBefore(el) {
  try {
    if (isField(el)) return el.value.slice(0, el.selectionStart).slice(-1);
    const sel = document.getSelection();
    const n = sel.focusNode;
    return n && n.nodeType === 3 ? n.data.slice(0, sel.focusOffset).slice(-1) : '';
  } catch (_) {
    return '';
  }
}

/** 直接修改欄位內容並通知網頁（execCommand 無法使用時的備援） */
function setFieldText(el, text) {
  const s = el.selectionStart === null ? el.value.length : el.selectionStart;
  const e = el.selectionEnd === null ? s : el.selectionEnd;
  const proto = el.localName === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  if (el.selectionStart === null) {
    // type=email 沒有選取範圍：接在最後面（用原型的 setter，React 才會察覺變更）
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, el.value + text);
  } else el.setRangeText(text, s, e, 'end');
  el.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true, composed: true }));
}

/**
 * 在游標處輸入文字。主要使用 execCommand('insertText')：瀏覽器會產生與真正打字相同的
 * beforeinput／input 事件，React、ProseMirror、Lexical 等編輯器都能正確處理，也可以用 Ctrl+Z 復原。
 */
function insertText(el, text) {
  if (!text) return;
  let handled = false;
  const mark = () => (handled = true);
  window.addEventListener('beforeinput', mark, true);
  window.addEventListener('input', mark, true);
  try {
    if (document.execCommand('insertText', false, text)) handled = true;
  } catch (_) {
    /* 改用備援方式 */
  }
  window.removeEventListener('beforeinput', mark, true);
  window.removeEventListener('input', mark, true);
  if (handled) return; // 有事件就代表網頁已經收到，再輸入一次會重複
  if (isField(el)) {
    setFieldText(el, text);
    return;
  }
  const sel = document.getSelection();
  if (!sel || !sel.rangeCount || !el.contains(sel.focusNode)) return;
  const r = sel.getRangeAt(0);
  r.deleteContents();
  const node = document.createTextNode(text);
  r.insertNode(node);
  sel.collapse(node, text.length);
  el.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text, bubbles: true, composed: true }));
}

/** 焦點已經離開 el 時，把還沒送出的文字補回原本的輸入框 */
function insertDetached(el, text) {
  if (!text || !el.isConnected) return;
  if (isField(el)) {
    setFieldText(el, text);
    return;
  }
  const now = deepActive();
  el.focus({ preventScroll: true });
  insertText(el, text);
  if (now && now !== el && now !== document.body && now.focus) now.focus({ preventScroll: true });
}

module.exports = { editableOf, deepActive, charBefore, insertText, insertDetached, isField };

},
'content/inline.js': function (module, exports, require) {
'use strict';
/**
 * 把組字內容畫在輸入框的游標處，看起來像直接打在裡面（與微軟注音相同），但不更動網頁的內容。
 *
 *  - textarea／input：照著原本的樣式重畫一份內容蓋在上面，組字內容插在游標處，後面的字會跟著往後移、換行
 *  - contenteditable（ProseMirror、Lexical 等）：只重畫游標所在那一行後面的部分
 *
 * 量不出位置、游標不在看得到的範圍內時，draw() 回傳 null 或 shown() 為 false，由呼叫端改用浮動的組字框。
 */
const { isField } = require('content/editable.js');

const MAX_FIELD = 20000; // 內容更長時不重畫整個欄位，避免打字變慢
const MAX_TAIL = 2000;
const TEXT_STYLE = [
  'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariant', 'fontFeatureSettings', 'fontKerning',
  'letterSpacing', 'wordSpacing', 'textTransform', 'lineHeight', 'tabSize', 'wordBreak', 'overflowWrap', 'lineBreak',
  'direction', 'color',
];
const INLINE_TAGS = /^(b|strong|i|em|u|s|del|code|span|a|mark|sub|sup|small)$/;

const px = (v) => parseFloat(v) || 0;
const sheer = (color) => color === 'transparent' || /^rgba\(.*,\s*0\)$/.test(color);

function make(tag, style, text) {
  const el = document.createElement(tag);
  Object.assign(el.style, style);
  if (text !== undefined) el.textContent = text;
  return el;
}

/**
 * 輸入框背後的底色：由內往外疊到第一個不透明的顏色。
 * 顏色可能是 oklch() 等格式，所以不自己計算，交給瀏覽器用多層背景合成。
 */
function backdrop(el) {
  const layers = [];
  let scheme = 'normal';
  for (let n = el; n; n = n.parentElement || (n.getRootNode() || {}).host) {
    const cs = getComputedStyle(n);
    if (n === el) scheme = cs.colorScheme;
    const c = cs.backgroundColor;
    if (sheer(c)) continue;
    layers.push(`linear-gradient(${c},${c})`);
    if (/^rgb\(/.test(c)) break;
  }
  return { backgroundImage: layers.join(',') || 'none', backgroundColor: 'Canvas', colorScheme: scheme };
}

/** 組字內容：虛線底線、游標；anchor 為候選字視窗要對齊的字 */
function preedit(v, caretColor) {
  const wrap = make('span', {});
  wrap.dataset.role = 'preedit';
  const caret = v.caret === null || v.caret === undefined ? v.preedit.length : v.caret;
  const line = {
    textDecoration: 'underline dashed 1px currentColor', textUnderlineOffset: '0.2em', textDecorationSkipInk: 'none',
  };
  const bar = make('span', {
    display: 'inline-block', width: '0', height: '1em', verticalAlign: '-0.12em', position: 'relative', textIndent: '0',
  });
  const beam = make('span', { position: 'absolute', left: '0', top: '0', width: '1px', height: '100%', background: caretColor });
  bar.append(beam);
  const before = make('span', line, v.preedit.slice(0, caret));
  const after = make('span', line, v.preedit.slice(caret));
  wrap.append(before, bar, after);
  return { wrap, bar, beam, before, after, caret };
}

/** 組字內容中第 at 個字元在畫面上的位置 */
function charRect(p, at) {
  let node = p.before.firstChild;
  let k = at;
  if (at >= p.caret) {
    node = p.after.firstChild;
    k = at - p.caret;
  }
  if (node && node.nodeType === 3 && k < node.length) {
    const r = document.createRange();
    r.setStart(node, k);
    r.setEnd(node, Math.min(node.length, k + (node.data.codePointAt(k) > 0xffff ? 2 : 1)));
    const rects = r.getClientRects();
    if (rects.length) return rects[rects.length - 1];
  }
  return p.bar.getBoundingClientRect();
}

/** el 在畫面上看得到的範圍（扣掉被上層捲動區域遮住的部分） */
function visibleBox(el) {
  const box = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  let skip = false; // 絕對定位的元素不受 position: static 的上層元素裁切
  for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement || (n.getRootNode() || {}).host) {
    const cs = getComputedStyle(n);
    if (skip && cs.position === 'static') continue;
    if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
      const r = n.getBoundingClientRect();
      box.left = Math.max(box.left, r.left);
      box.top = Math.max(box.top, r.top);
      box.right = Math.min(box.right, r.right);
      box.bottom = Math.min(box.bottom, r.bottom);
    }
    if (cs.position === 'fixed') break;
    skip = cs.position === 'absolute';
  }
  return box;
}

/** 游標（直線）是否在範圍內 */
function inside(r, box) {
  const y = r.top + r.height / 2;
  return r.left >= box.left - 2 && r.left <= box.right + 2 && y >= box.top && y <= box.bottom;
}

function textStyle(cs) {
  const s = {};
  for (const k of TEXT_STYLE) s[k] = cs[k];
  return s;
}

const caretColorOf = (cs) => (!cs.caretColor || cs.caretColor === 'auto' || sheer(cs.caretColor) ? cs.color : cs.caretColor);

/** 文字看不見（例如另外用一層畫出內容的編輯器）或直書時，不能照著重畫 */
function readable(el, cs) {
  if (sheer(cs.color) || sheer(cs.webkitTextFillColor || '') || !cs.writingMode.startsWith('horizontal')) return false;
  for (let n = el; n; n = n.parentElement) if (px(getComputedStyle(n).opacity) < 0.3) return false;
  return true;
}

function drawField(root, el, v) {
  const r = el.getBoundingClientRect();
  const single = el.localName === 'input';
  const cs = getComputedStyle(el);
  if (el.clientWidth < 30 || el.clientHeight < 12 || !readable(el, cs)) return null;
  const { value } = el;
  if (value.length > MAX_FIELD) return null;
  const start = el.selectionStart === null ? value.length : el.selectionStart; // type=email 沒有選取範圍
  const end = el.selectionEnd === null ? start : el.selectionEnd;
  const scale = el.offsetWidth ? r.width / el.offsetWidth : 1;

  // 框線以內的範圍。Firefox 的單行欄位，clientLeft、clientWidth 等不含內距，所以改用框線寬度計算
  const inner = single ? {
    x: px(cs.borderLeftWidth), y: px(cs.borderTopWidth),
    w: el.offsetWidth - px(cs.borderLeftWidth) - px(cs.borderRightWidth), h: el.offsetHeight - px(cs.borderTopWidth) - px(cs.borderBottomWidth),
  } : { x: el.clientLeft, y: el.clientTop, w: el.clientWidth, h: el.clientHeight };
  const clip = make('div', {
    position: 'absolute', overflow: 'hidden', width: inner.w + 'px', height: inner.h + 'px',
    transformOrigin: '0 0', transform: Math.abs(scale - 1) > 0.01 ? `scale(${scale})` : 'none',
    borderRadius: cs.borderRadius, ...backdrop(el),
  });
  const flow = make('div', {
    ...textStyle(cs), position: 'absolute', left: '0', top: '0', boxSizing: 'border-box',
    paddingRight: cs.paddingRight, paddingLeft: cs.paddingLeft, textAlign: cs.textAlign, textIndent: cs.textIndent,
    ...(single
      ? { width: 'max-content', minWidth: '100%', whiteSpace: 'pre' }
      : { width: '100%', whiteSpace: cs.whiteSpace, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom }),
  });
  const p = preedit(v, caretColorOf(cs));
  flow.append(make('span', {}, value.slice(0, start)), p.wrap, make('span', {}, value.slice(end)));
  clip.append(flow);
  root.append(clip);
  return {
    p, cs, layer: clip,
    put(at) {
      at(clip, r.left + inner.x * scale, r.top + inner.y * scale);
      // 從原本的捲動位置開始，捲到看得見游標為止（與真正打字時相同）
      const box = clip.getBoundingClientRect();
      const c = p.bar.getBoundingClientRect();
      const reveal = (scroll, from, to, size, padStart, padEnd) => Math.max(0, Math.min(Math.max(scroll, to - size + padEnd), from - padStart));
      if (single) {
        const x = (c.left - box.left) / scale;
        flow.style.left = -reveal(el.scrollLeft, x, x + 2, inner.w, px(cs.paddingLeft), px(cs.paddingRight)) + 'px';
        // 單行欄位的文字垂直置中
        const top = px(cs.paddingTop);
        flow.style.top = top + (inner.h - top - px(cs.paddingBottom) - flow.offsetHeight) / 2 + 'px';
      } else {
        flow.style.left = -el.scrollLeft + 'px';
        flow.style.top = -reveal(el.scrollTop, (c.top - box.top) / scale, (c.bottom - box.top) / scale, inner.h, px(cs.paddingTop), px(cs.paddingBottom)) + 'px';
      }
    },
    shown: () => inside(p.bar.getBoundingClientRect(), visibleBox(el)),
  };
}

/** 游標在 contenteditable 中的位置 */
function caretRect(range, el, cs) {
  const rects = range.getClientRects();
  if (rects.length) return rects[rects.length - 1];
  const node = range.startContainer;
  if (node.nodeType === 1) {
    const next = node.childNodes[range.startOffset];
    const prev = node.childNodes[range.startOffset - 1];
    if (prev && prev.nodeType === 1 && prev.localName !== 'br') {
      const b = prev.getBoundingClientRect();
      if (b.height) return { left: b.right, top: b.top, height: b.height };
    }
    if (next && next.nodeType === 1) {
      const b = next.getBoundingClientRect();
      if (b.height) return { left: b.left, top: b.top, height: b.height };
    }
  }
  // 空的段落：從內容區左上角開始
  const b = el.getBoundingClientRect();
  const lh = px(cs.lineHeight) || px(cs.fontSize) * 1.2;
  return b.height ? { left: b.left + px(cs.borderLeftWidth) + px(cs.paddingLeft), top: b.top + px(cs.borderTopWidth) + px(cs.paddingTop), height: lh } : null;
}

/** 重畫游標後面、同一段落的文字（保留粗體、顏色等樣式）；含有圖片、換行等無法重畫的內容時回傳 null */
function tailOf(range, block) {
  const tail = document.createRange();
  tail.setStart(range.endContainer, range.endOffset);
  tail.setEnd(block, block.childNodes.length);
  const nodes = [...tail.cloneContents().querySelectorAll('*')];
  const plain = nodes.every((n, i) => INLINE_TAGS.test(n.localName) || (n.localName === 'br' && i === nodes.length - 1));
  if (!plain || tail.toString().length > MAX_TAIL) return null;
  const out = [];
  const texts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  for (let n = texts.nextNode(); n; n = texts.nextNode()) {
    const data = tail.intersectsNode(n) ? n.data.slice(n === tail.startContainer ? tail.startOffset : 0) : '';
    if (!data) continue;
    const span = make('span', { ...textStyle(getComputedStyle(n.parentElement)), lineHeight: 'inherit' }, data);
    for (let el = n.parentElement; el !== block; el = el.parentElement) {
      const c = getComputedStyle(el).backgroundColor;
      if (sheer(c)) continue;
      span.style.backgroundColor = c;
      break;
    }
    out.push(span);
  }
  return out;
}

function drawRich(root, target, v) {
  const sel = document.getSelection();
  if (!sel || !sel.rangeCount || !target.contains(sel.focusNode)) return null;
  const range = sel.getRangeAt(0).cloneRange();
  const node = range.startContainer;
  let el = node.nodeType === 1 ? node : node.parentElement;
  // 游標停在編輯區本身時，樣式與位置以裡面的段落為準
  if (node.nodeType === 1) {
    const child = node.childNodes[range.startOffset] || node.childNodes[range.startOffset - 1];
    if (child && child.nodeType === 1 && getComputedStyle(child).display === 'block') el = child;
  }
  const cs = getComputedStyle(el);
  const t = target.getBoundingClientRect();
  if (t.width < 30 || t.height < 12 || !readable(el, cs)) return null;
  const start = range.cloneRange();
  start.collapse(true);
  const at0 = caretRect(start, el, cs);
  const view = visibleBox(el);
  if (!at0 || !inside(at0, view)) return null; // 游標被捲到看不見的地方

  let block = el;
  while (block !== target && /^(inline|contents)/.test(getComputedStyle(block).display)) block = block.parentElement;
  const bs = getComputedStyle(block);
  const b = block.getBoundingClientRect();
  const left = b.left + px(bs.borderLeftWidth) + px(bs.paddingLeft);
  const right = b.right - px(bs.borderRightWidth) - px(bs.paddingRight);
  const lh = px(cs.lineHeight) || at0.height;
  const top = at0.top + at0.height / 2 - lh / 2;
  if (right - left < 20 || at0.left < left - 2 || at0.left > right + 2) return null;

  const empty = !target.textContent.trim();
  const tail = empty ? [] : tailOf(range, block);
  const bg = backdrop(el);
  const layer = make('div', { position: 'absolute' });
  // 蓋住原本的游標、提示文字與後面的字
  const cover = (x, y, w, h) => w > 0 && h > 0 && layer.append(make('div', {
    ...bg, position: 'absolute', left: x - left + 'px', top: y - top + 'px', width: w + 'px', height: h + 'px',
  }));
  if (tail !== null) {
    cover(at0.left, top, right - at0.left, lh);
    const bottom = Math.min(view.bottom, empty ? t.bottom : b.bottom - px(bs.paddingBottom));
    cover(left, top + lh, right - left, bottom - top - lh);
  }
  const flow = make('div', {
    ...textStyle(cs), lineHeight: lh + 'px', position: 'absolute', left: '0', top: '0', width: right - left + 'px',
    textIndent: at0.left - left + 'px', textAlign: 'left',
    whiteSpace: /^(pre|break)/.test(cs.whiteSpace) ? cs.whiteSpace : 'pre-wrap', overflowWrap: 'anywhere',
  });
  const p = preedit(v, caretColorOf(cs));
  Object.assign(p.wrap.style, bg);
  flow.append(p.wrap);
  if (tail) {
    const rest = make('span', bg);
    rest.append(...tail);
    flow.append(rest);
  }
  layer.append(flow);
  root.append(layer);
  // 換行後超出編輯器的部分也鋪上底色，不和下面的內容疊在一起
  cover(left, top + lh, right - left, flow.offsetHeight - lh);
  layer.append(flow);
  return {
    p, cs, layer,
    put: (at) => at(layer, left, top),
    // 換行後可以超出編輯器（真正送出時編輯器會變高），但不能超出畫面
    shown: () => inside(p.bar.getBoundingClientRect(), { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }),
  };
}

/**
 * 在 root 中畫出組字內容。回傳 {put, shown, p, cs, layer}，放不進輸入框時回傳 null。
 * put(at)：依 at(元素, x, y) 擺到定位；之後才能用 charRect 量字的位置，用 shown() 確認看得到。
 */
function draw(root, target, v) {
  try {
    return isField(target) ? drawField(root, target, v) : drawRich(root, target, v);
  } catch (err) {
    console.error('[中文輸入法] 無法在游標處顯示組字內容', err);
    return null;
  }
}

/** 輸入框或游標移動時會改變的值，用來判斷是否需要重畫 */
function signature(target) {
  const r = target.getBoundingClientRect();
  const s = [r.left, r.top, r.width, r.height, target.scrollTop, target.scrollLeft];
  if (isField(target)) s.push(target.value.length, target.selectionStart);
  else {
    const sel = document.getSelection();
    const el = sel && sel.focusNode && (sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement);
    if (el) s.push(el.getBoundingClientRect().top, el.getBoundingClientRect().left, sel.focusOffset);
  }
  return s.map((n) => (typeof n === 'number' ? Math.round(n) : n)).join();
}

module.exports = { draw, preedit, charRect, signature, make };

},
'content/keys.js': function (module, exports, require) {
'use strict';
/** 把鍵盤事件換成交給輸入法的輸入（不碰網頁，可用 Node.js 單獨測試） */

const NUMPAD = 3; // KeyboardEvent.DOM_KEY_LOCATION_NUMPAD

/**
 * 是否為按著 Shift 打的英文字母。
 * 真的按著 Shift 時，大小寫會與 Caps Lock 相反（平常大寫，Caps Lock 開著時小寫）。
 * 大小寫與 Caps Lock 相同，表示 Shift 沒有作用在這個字母上：是遠端桌面在按鍵前後自動補上的，不算按了 Shift。
 */
function isShiftLetter(e) {
  if (!e.shiftKey || !/^[A-Za-z]$/.test(e.key)) return false;
  return (e.key !== e.key.toLowerCase()) !== e.getModifierState('CapsLock');
}

/**
 * 中文模式下打出一個字元：literal 為原樣輸入（數字鍵盤、Shift+字母），char 為交給輸入法的按鍵。
 * @param {boolean} shiftEnglish 設定「按住 Shift 打英文」
 */
function charInput(e, shiftEnglish) {
  return { kind: e.location === NUMPAD || (shiftEnglish && isShiftLetter(e)) ? 'literal' : 'char', ch: e.key };
}

module.exports = { isShiftLetter, charInput };

},
'content/history.js': function (module, exports, require) {
'use strict';

/**
 * 跨平台（含 RHEL 8.8 Linux / Windows / macOS）輸入框復原（Ctrl+Z）與下一步（Ctrl+Y / Ctrl+Shift+Z）管理器。
 *
 * 解決問題：
 *  1. Linux Chromium 原生 <textarea>/<input> 不支援 Ctrl+Y 下一步（或被當成 yank），且 setRangeText / 程式寫入會清空原生歷史。
 *  2. VS Code CustomTextEditor 外層快捷鍵可能攔截 Ctrl+Z / Ctrl+Y。
 *  3. 讓每次中文輸入法送出詞句（commit）、貼上表格、格式化表格與英文打字都成為乾淨可復原／重做的步驟。
 */
const { isField } = require('content/editable.js');

const MAX_STEPS = 200;
const COALESCE_MS = 380;

/**
 * @typedef {object} HistoryEntry
 * @property {string} value
 * @property {number} start
 * @property {number} end
 * @property {string} tag
 * @property {number} time
 */

class FieldUndoManager {
  constructor() {
    /** @type {WeakMap<Element, { stack: HistoryEntry[], index: number }>} */
    this.records = new WeakMap();
    this.applying = false;
  }

  /**
   * 讀取欄位目前狀態快照
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   * @param {string} [tag]
   * @returns {HistoryEntry}
   */
  _snap(el, tag = 'edit') {
    const val = el.value ?? '';
    const start = typeof el.selectionStart === 'number' ? el.selectionStart : val.length;
    const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : start;
    return {
      value: val,
      start,
      end,
      tag,
      time: Date.now(),
    };
  }

  /**
   * 確保欄位已有初始歷史紀錄
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   */
  ensure(el) {
    if (!el || !isField(el)) return null;
    let rec = this.records.get(el);
    if (!rec) {
      rec = { stack: [this._snap(el, 'init')], index: 0 };
      this.records.set(el, rec);
    }
    return rec;
  }

  /**
   * 當載入另一張知識卡或清空表單時，重設該欄位的歷史基準點
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   */
  reset(el) {
    if (!el || !isField(el)) return;
    this.records.set(el, {
      stack: [this._snap(el, 'init')],
      index: 0,
    });
  }

  /**
   * 在程式或輸入法即將修改欄位前先同步游標位置到目前節點
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   */
  syncSelectionBeforeEdit(el) {
    if (!el || !isField(el) || this.applying) return;
    const rec = this.ensure(el);
    if (!rec) return;
    const cur = rec.stack[rec.index];
    if (cur && cur.value === el.value) {
      if (typeof el.selectionStart === 'number') cur.start = el.selectionStart;
      if (typeof el.selectionEnd === 'number') cur.end = el.selectionEnd;
    } else {
      // 欄位曾被外部未通知地改過值，補上一筆基準快照
      this.push(el, 'sync', false);
    }
  }

  /**
   * 記錄一筆新的歷史狀態
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   * @param {string} [tag] 'ime' | 'type' | 'delete' | 'paste' | 'table'
   * @param {boolean} [allowCoalesce] 是否允許合併短時間內的連續英數打字
   */
  push(el, tag = 'edit', allowCoalesce = false) {
    if (!el || !isField(el) || this.applying) return;
    const rec = this.ensure(el);
    if (!rec) return;

    const snap = this._snap(el, tag);
    const cur = rec.stack[rec.index];
    if (cur && cur.value === snap.value) {
      cur.start = snap.start;
      cur.end = snap.end;
      return;
    }

    // 捨棄 redo 分支
    if (rec.index < rec.stack.length - 1) {
      rec.stack.length = rec.index + 1;
    }

    // 連續一般打字（非換行、非空白分詞、非中文組字送出）在短時間內合併為一步
    if (
      allowCoalesce &&
      cur &&
      cur.tag === tag &&
      (tag === 'type' || tag === 'delete') &&
      snap.time - cur.time <= COALESCE_MS
    ) {
      const diff = snap.value.length - cur.value.length;
      const insertedChar = diff === 1 ? snap.value[snap.start - 1] : '';
      const isWordBoundary = insertedChar === ' ' || insertedChar === '\n' || insertedChar === '\t';
      if (!isWordBoundary && Math.abs(diff) <= 1) {
        rec.stack[rec.index] = snap;
        return;
      }
    }

    rec.stack.push(snap);
    if (rec.stack.length > MAX_STEPS) {
      rec.stack.shift();
    }
    rec.index = rec.stack.length - 1;
  }

  /**
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   * @returns {boolean}
   */
  canUndo(el) {
    if (!el || !isField(el)) return false;
    const rec = this.records.get(el);
    return Boolean(rec && rec.index > 0);
  }

  /**
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   * @returns {boolean}
   */
  canRedo(el) {
    if (!el || !isField(el)) return false;
    const rec = this.records.get(el);
    return Boolean(rec && rec.index < rec.stack.length - 1);
  }

  /**
   * 復原上一步 (Ctrl+Z)
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   * @returns {boolean} 是否成功執行復原
   */
  undo(el) {
    if (!el || !isField(el)) return false;
    const rec = this.ensure(el);
    if (!rec) return false;

    // 若目前值與堆疊頂端不同，先存下目前狀態再退一步
    const cur = rec.stack[rec.index];
    if (cur && cur.value !== el.value) {
      this.push(el, 'sync', false);
    }
    if (rec.index <= 0) return false;

    rec.index -= 1;
    this._applyEntry(el, rec.stack[rec.index], 'historyUndo');
    return true;
  }

  /**
   * 下一步／重做 (Ctrl+Y / Ctrl+Shift+Z)
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   * @returns {boolean} 是否成功執行下一步
   */
  redo(el) {
    if (!el || !isField(el)) return false;
    const rec = this.records.get(el);
    if (!rec || rec.index >= rec.stack.length - 1) return false;

    rec.index += 1;
    this._applyEntry(el, rec.stack[rec.index], 'historyRedo');
    return true;
  }

  /**
   * @param {HTMLInputElement | HTMLTextAreaElement} el
   * @param {HistoryEntry} entry
   * @param {'historyUndo' | 'historyRedo'} inputType
   */
  _applyEntry(el, entry, inputType) {
    this.applying = true;
    try {
      const proto = el.localName === 'textarea'
        ? (typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null)
        : (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null);
      const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null;
      if (setter) {
        setter.call(el, entry.value);
      } else {
        el.value = entry.value;
      }
      if (typeof el.setSelectionRange === 'function') {
        try {
          el.setSelectionRange(entry.start, entry.end);
        } catch {
          // type=email 等不支援 selectionRange 時忽略
        }
      }
      if (typeof InputEvent === 'function') {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType }));
      } else {
        el.dispatchEvent({ type: 'input', bubbles: true });
      }
    } finally {
      this.applying = false;
    }
  }
}

module.exports = { FieldUndoManager };

}
};
const cache = {};
const load = (id) => {
  if (!cache[id]) {
    const m = (cache[id] = { exports: {} });
    defs[id](m, m.exports, load);
  }
  return cache[id].exports;
};
load('content/webviewController.js');
})();
