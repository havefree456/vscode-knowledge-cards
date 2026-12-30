'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { Engine } = require('../src/ime/content/engine');
const { UserModel } = require('../src/ime/engine/dictionary');

const DATA_DIR = path.resolve(__dirname, '..', 'data');

test('離線中文輸入法引擎支援注音、拼音與倉頡組字轉換', () => {
  const engine = new Engine();
  engine.add({
    'bopomofo.txt': fs.readFileSync(path.join(DATA_DIR, 'bopomofo.txt'), 'utf8'),
    'pinyin.json': fs.readFileSync(path.join(DATA_DIR, 'pinyin.json'), 'utf8'),
    'cangjie.txt': fs.readFileSync(path.join(DATA_DIR, 'cangjie.txt'), 'utf8'),
  });

  const user = new UserModel();
  const opts = { pageSize: 9, maxSyllables: 20, associated: false, chinesePunct: false, width: (t) => t };

  // 1. 注音大千鍵盤：「ㄓㄨㄥ ㄨㄣˊ」 -> 「5j/ jp6」 -> 中文
  const zhuyin = engine.create('zhuyin', user, opts);
  for (const ch of '5j/ jp6') {
    zhuyin.handle({ kind: 'char', ch });
  }
  const zyView = zhuyin.view();
  assert.equal(zyView.preedit, '中文');
  const zyCommit = zhuyin.handle({ kind: 'key', name: 'Enter' });
  assert.equal(zyCommit.commit, '中文');

  // 2. 拼音：「zhongwen」 -> 候選第一名為「中文」，按 Enter 送出「中文」
  const pinyin = engine.create('pinyin', user, opts);
  for (const ch of 'zhongwen') {
    pinyin.handle({ kind: 'char', ch });
  }
  assert.equal(pinyin.view().preedit, "zhong'wen");
  assert.equal(pinyin.view().candidates.items[0], '中文');
  assert.equal(pinyin.handle({ kind: 'key', name: 'Enter' }).commit, '中文');

  // 3. 倉頡：「中」= l + 空白鍵選入組字區，按 Enter 送出
  const cangjie = engine.create('cangjie', user, opts);
  cangjie.handle({ kind: 'char', ch: 'l' });
  cangjie.handle({ kind: 'char', ch: ' ' });
  assert.equal(cangjie.view().preedit, '中');
  const cjRes = cangjie.handle({ kind: 'key', name: 'Enter' });
  assert.equal(cjRes.commit, '中');
});
