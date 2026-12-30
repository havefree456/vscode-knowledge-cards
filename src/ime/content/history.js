'use strict';

/**
 * 跨平台（含 RHEL 8.8 Linux / Windows / macOS）輸入框復原（Ctrl+Z）與下一步（Ctrl+Y / Ctrl+Shift+Z）管理器。
 *
 * 解決問題：
 *  1. Linux Chromium 原生 <textarea>/<input> 不支援 Ctrl+Y 下一步（或被當成 yank），且 setRangeText / 程式寫入會清空原生歷史。
 *  2. VS Code CustomTextEditor 外層快捷鍵可能攔截 Ctrl+Z / Ctrl+Y。
 *  3. 讓每次中文輸入法送出詞句（commit）、貼上表格、格式化表格與英文打字都成為乾淨可復原／重做的步驟。
 */
const { isField } = require('./editable');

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
