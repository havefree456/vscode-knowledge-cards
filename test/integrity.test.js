// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDeckJson } = require('../src/deckModel');

const ROOT = path.resolve(__dirname, '..');

test('package.json 已移除所有 AI 問答命令／設定，且所有選單命令皆已在 src/extension.js 註冊', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const extSource = fs.readFileSync(path.join(ROOT, 'src', 'extension.js'), 'utf8');

  /** @type {Set<string>} */
  const declaredCommands = new Set(pkg.contributes.commands.map((/** @type {any} */ c) => c.command));

  // 確認舊 AI 命令與設定已完全移除
  assert.equal(declaredCommands.has('knowledgeCards.openAiQa'), false);
  assert.equal(declaredCommands.has('knowledgeCards.askDeckAi'), false);
  assert.equal(declaredCommands.has('knowledgeCards.configureAi'), false);
  for (const propKey of Object.keys(pkg.contributes.configuration.properties)) {
    assert.equal(propKey.startsWith('knowledgeCards.ai.'), false, `不應殘留 AI 設定：${propKey}`);
  }

  // 確認預設統一資料夾為 knowledge-cards 且中文輸入法預設啟用
  assert.equal(pkg.contributes.configuration.properties['knowledgeCards.storageFolder'].default, 'knowledge-cards');
  assert.equal(pkg.contributes.configuration.properties['knowledgeCards.chineseIme.enabled'].default, true);

  for (const cmd of declaredCommands) {
    assert.ok(
      extSource.includes(`'${cmd}'`),
      `src/extension.js 缺少註冊命令：${cmd}`,
    );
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

test('Webview HTML 與前端腳本所有 getElementById 節點完全對應、版面為左建立右搜尋且符合 CSP 規範', () => {
  const htmlModuleSource = fs.readFileSync(path.join(ROOT, 'src', 'webviewHtml.js'), 'utf8');
  const webviewJsSource = fs.readFileSync(path.join(ROOT, 'media', 'webview.js'), 'utf8');

  // 確認無殘留 AI 問答視圖
  assert.equal(htmlModuleSource.includes('qa-view'), false);
  assert.equal(htmlModuleSource.includes('AI 檢索問答'), false);

  // 確認左側「建立／編輯知識卡」在 DOM 順序中位於右側「查看／搜尋知識卡」之前
  const editorIdx = htmlModuleSource.indexOf('class="card-editor-pane"');
  const browserIdx = htmlModuleSource.indexOf('class="cards-browser-pane"');
  assert.ok(editorIdx > 0 && browserIdx > 0 && editorIdx < browserIdx, '建立知識卡區塊應位於左側（DOM 前方）');

  const idRefs = Array.from(webviewJsSource.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)).map((m) => m[1]);
  assert.ok(idRefs.length >= 35);

  for (const id of idRefs) {
    assert.ok(
      htmlModuleSource.includes(`id="${id}"`),
      `src/webviewHtml.js 缺少對應的 DOM ID：#${id}`,
    );
  }

  assert.equal(/\bonclick\s*=/i.test(htmlModuleSource), false, '不應使用 inline onclick');
  assert.equal(/\bstyle\s*=/i.test(htmlModuleSource), false, '不應使用 inline style 違反 CSP');
  assert.equal(/<dialog[^>]*role=["']dialog["']/i.test(htmlModuleSource), false);
  assert.equal(/<dialog[^>]*aria-modal=/i.test(htmlModuleSource), false);

  // 確認離線中文輸入法 bundle 與詞庫檔案存在
  assert.equal(fs.existsSync(path.join(ROOT, 'media', 'ime.js')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'data', 'bopomofo.txt')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'data', 'cangjie.txt')), true);
  assert.equal(fs.existsSync(path.join(ROOT, 'data', 'pinyin.json')), true);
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
