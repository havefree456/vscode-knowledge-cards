'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { FieldUndoManager } = require('../src/ime/content/history');
const { detectHistoryShortcut } = require('../src/ime/content/webviewController');
const { STRINGS, normalizeLang, t } = require('../media/i18n');

function createMockTextarea(initialValue = '') {
  const el = {
    nodeType: 1,
    localName: 'textarea',
    disabled: false,
    readOnly: false,
    value: initialValue,
    selectionStart: initialValue.length,
    selectionEnd: initialValue.length,
    lastEvent: null,
    setSelectionRange(s, e) {
      this.selectionStart = s;
      this.selectionEnd = e;
    },
    dispatchEvent(ev) {
      this.lastEvent = ev;
      return true;
    },
  };
  return el;
}

test('detectHistoryShortcut 正確辨識 Ctrl+Z (復原) 與 Ctrl+Y / Ctrl+Shift+Z (下一步)', () => {
  assert.equal(
    detectHistoryShortcut({ ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, code: 'KeyZ', key: 'z' }),
    'undo',
  );
  assert.equal(
    detectHistoryShortcut({ ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, code: 'KeyY', key: 'y' }),
    'redo',
  );
  assert.equal(
    detectHistoryShortcut({ ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, code: 'KeyZ', key: 'Z' }),
    'redo',
  );
  assert.equal(
    detectHistoryShortcut({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, code: 'KeyZ', key: 'z' }),
    null,
  );
});

test('FieldUndoManager 支援中文輸入法多次送出詞句與表格貼上的逐步 Ctrl+Z 復原與 Ctrl+Y 下一步', () => {
  const history = new FieldUndoManager();
  const field = createMockTextarea('');
  history.reset(field);

  assert.equal(history.canUndo(field), false);
  assert.equal(history.canRedo(field), false);

  // 第一步：輸入法送出「數位邏輯」
  history.syncSelectionBeforeEdit(field);
  field.value = '數位邏輯';
  field.setSelectionRange(4, 4);
  history.push(field, 'ime', false);

  // 第二步：輸入法送出「時序分析」
  history.syncSelectionBeforeEdit(field);
  field.value = '數位邏輯時序分析';
  field.setSelectionRange(8, 8);
  history.push(field, 'ime', false);

  // 第三步：貼上表格
  history.syncSelectionBeforeEdit(field);
  field.value = '數位邏輯時序分析\n| Signal | Width |';
  field.setSelectionRange(field.value.length, field.value.length);
  history.push(field, 'table', false);

  assert.equal(history.canUndo(field), true);

  // Ctrl+Z 第一次：退回貼上表格前
  assert.equal(history.undo(field), true);
  assert.equal(field.value, '數位邏輯時序分析');
  assert.equal(field.selectionStart, 8);

  // Ctrl+Z 第二次：退回「數位邏輯」
  assert.equal(history.undo(field), true);
  assert.equal(field.value, '數位邏輯');
  assert.equal(field.selectionStart, 4);

  // Ctrl+Z 第三次：退回空白
  assert.equal(history.undo(field), true);
  assert.equal(field.value, '');
  assert.equal(history.canUndo(field), false);
  assert.equal(history.canRedo(field), true);

  // Ctrl+Y 第一次：重做回「數位邏輯」
  assert.equal(history.redo(field), true);
  assert.equal(field.value, '數位邏輯');

  // Ctrl+Y 第二次：重做回「數位邏輯時序分析」
  assert.equal(history.redo(field), true);
  assert.equal(field.value, '數位邏輯時序分析');

  // Ctrl+Y 第三次：重做回表格內容
  assert.equal(history.redo(field), true);
  assert.equal(field.value, '數位邏輯時序分析\n| Signal | Width |');
  assert.equal(history.canRedo(field), false);
});

test('i18n 多語系字典預設為英文 en，且英文與繁體中文所有翻譯鍵值 100% 對齊', () => {
  assert.equal(normalizeLang(undefined), 'en');
  assert.equal(normalizeLang('en-US'), 'en');
  assert.equal(normalizeLang('zh-TW'), 'zh-TW');
  assert.equal(normalizeLang('zh-Hant'), 'zh-TW');

  const enKeys = Object.keys(STRINGS.en).sort();
  const zhKeys = Object.keys(STRINGS['zh-TW']).sort();
  assert.deepEqual(zhKeys, enKeys, '英文與繁體中文字典鍵值必須完全一致');

  assert.equal(t('en', 'cardsCountUnit', 5), '5 cards');
  assert.equal(t('zh-TW', 'cardsCountUnit', 5), '5 張卡');
});
