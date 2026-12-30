'use strict';
/**
 * VS Code Webview 離線中文輸入法控制器（支援注音、拼音、倉頡，以及組字與輸入框的 Ctrl+Z 復原／Ctrl+Y 下一步）。
 * 專為 RHEL 8.8 等無系統網頁中文輸入法之環境設計，並支援即時開關控制（預設啟用）。
 */
const { Engine, LABELS } = require('./engine');
const { TapDetector } = require('./taps');
const { Overlay } = require('./overlay');
const { charInput } = require('./keys');
const { editableOf, deepActive, charBefore, insertText, insertDetached, isField } = require('./editable');
const { FieldUndoManager } = require('./history');
const { UserModel } = require('../engine/dictionary');
const { ctrlSymbol, fullWidthText } = require('../engine/punctuation');
const { SpecialInput } = require('../engine/special');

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
