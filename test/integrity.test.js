// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDeckJson } = require('../src/deckModel');

const ROOT = path.resolve(__dirname, '..');

test('package.json 預設語言為英文 en，且所有 NLS %key% 皆同時存在於 package.nls.json 與 package.nls.zh-tw.json', () => {
  const pkgRaw = fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8');
  const pkg = JSON.parse(pkgRaw);
  const nlsEn = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.json'), 'utf8'));
  const nlsZh = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.nls.zh-tw.json'), 'utf8'));
  const extSource = fs.readFileSync(path.join(ROOT, 'src', 'extension.js'), 'utf8');

  assert.equal(pkg.contributes.configuration.properties['knowledgeCards.language'].default, 'en');
  assert.equal(pkg.contributes.configuration.properties['knowledgeCards.storageFolder'].default, 'knowledge-cards');
  assert.equal(pkg.contributes.configuration.properties['knowledgeCards.chineseIme.enabled'].default, true);

  // 確保所有設定皆宣告 machine-overridable scope，支援 Remote-SSH 遠端主機與本機雙環境寫入
  for (const [propKey, propSchema] of Object.entries(pkg.contributes.configuration.properties)) {
    assert.equal(
      /** @type {any} */ (propSchema).scope,
      'machine-overridable',
      `設定項 ${propKey} 應宣告 scope 為 "machine-overridable" 以避免 Remote-SSH 未註冊設定錯誤`,
    );
  }

  // 檢查所有 %...% 翻譯佔位符在英／中 NLS 檔皆有定義
  const placeholders = Array.from(pkgRaw.matchAll(/%([a-zA-Z0-9._-]+)%/g)).map((m) => m[1]);
  assert.ok(placeholders.length >= 25);
  for (const key of placeholders) {
    assert.ok(Object.prototype.hasOwnProperty.call(nlsEn, key), `package.nls.json 缺少鍵值：${key}`);
    assert.ok(Object.prototype.hasOwnProperty.call(nlsZh, key), `package.nls.zh-tw.json 缺少鍵值：${key}`);
  }

  /** @type {Set<string>} */
  const declaredCommands = new Set(pkg.contributes.commands.map((/** @type {any} */ c) => c.command));
  for (const cmd of declaredCommands) {
    assert.ok(extSource.includes(`'${cmd}'`), `src/extension.js 缺少註冊命令：${cmd}`);
  }

  for (const kb of pkg.contributes.keybindings) {
    assert.ok(declaredCommands.has(kb.command), `keybindings 引用了未宣告的命令：${kb.command}`);
  }

  for (const [menuName, entries] of Object.entries(pkg.contributes.menus)) {
    for (const item of /** @type {any[]} */ (entries)) {
      assert.ok(declaredCommands.has(item.command), `menus.${menuName} 引用了未宣告的命令：${item.command}`);
    }
  }
});

test('Webview HTML 包含 3:1 可拖曳分界線、卡庫基本資訊、醒目建立新卡按鈕與 EN/中文切換器，且所有 ID 完全對應', () => {
  const htmlModuleSource = fs.readFileSync(path.join(ROOT, 'src', 'webviewHtml.js'), 'utf8');
  const webviewJsSource = fs.readFileSync(path.join(ROOT, 'media', 'webview.js'), 'utf8');

  // 確認順序：左側編輯區 -> 中間可拖曳分界線 (預設 75 = 3:1) -> 右側卡庫基本資訊與搜尋區
  const editorIdx = htmlModuleSource.indexOf('id="left-editor-pane"');
  const splitterIdx = htmlModuleSource.indexOf('id="pane-splitter"');
  const browserIdx = htmlModuleSource.indexOf('id="right-browser-pane"');
  const deckInfoIdx = htmlModuleSource.indexOf('id="deck-info-panel"');
  assert.ok(editorIdx > 0 && splitterIdx > editorIdx && browserIdx > splitterIdx);
  assert.ok(deckInfoIdx > browserIdx, '知識卡庫基本資訊應位於右側查看／搜尋區塊內');
  assert.ok(htmlModuleSource.includes('aria-valuenow="75"'), '預設分界線應為 75% (3:1 比例)');
  assert.ok(htmlModuleSource.includes('btn-create-cta'), '切換為建立新卡按鈕應使用顯眼 btn-create-cta 樣式');

  const idRefs = Array.from(webviewJsSource.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)).map((m) => m[1]);
  assert.ok(idRefs.length >= 60);

  for (const id of idRefs) {
    assert.ok(
      htmlModuleSource.includes(`id="${id}"`),
      `src/webviewHtml.js 缺少對應的 DOM ID：#${id}`,
    );
  }

  assert.equal(/\bonclick\s*=/i.test(htmlModuleSource), false);
  assert.equal(/\bstyle\s*=/i.test(htmlModuleSource), false);
  assert.equal(/<dialog[^>]*role=["']dialog["']/i.test(htmlModuleSource), false);
  assert.equal(/<dialog[^>]*aria-modal=/i.test(htmlModuleSource), false);
});

test('examples/demo-study.kcards 與 schemas/kcards.schema.json 結構有效', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas', 'kcards.schema.json'), 'utf8'));
  assert.equal(schema.properties.format.const, 'vscode-knowledge-cards');

  const demoRaw = fs.readFileSync(path.join(ROOT, 'examples', 'demo-study.kcards'), 'utf8');
  const demoDeck = parseDeckJson(demoRaw, 'demo');
  assert.equal(demoDeck.format, 'vscode-knowledge-cards');
  assert.equal(demoDeck.version, 1);
  assert.ok(demoDeck.cards.length >= 3);
});
