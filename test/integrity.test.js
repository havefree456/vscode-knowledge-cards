// @ts-check
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDeckJson } = require('../src/deckModel');

const ROOT = path.resolve(__dirname, '..');

test('package.json 所有選單與快捷鍵引用的 command 皆已定義且於 src/extension.js 註冊', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const extSource = fs.readFileSync(path.join(ROOT, 'src', 'extension.js'), 'utf8');

  /** @type {Set<string>} */
  const declaredCommands = new Set(pkg.contributes.commands.map((/** @type {any} */ c) => c.command));
  assert.ok(declaredCommands.size >= 15);

  // 檢查所有宣告的 command 都有在 src/extension.js 中呼叫 register(...)
  for (const cmd of declaredCommands) {
    assert.ok(
      extSource.includes(`'${cmd}'`),
      `src/extension.js 缺少註冊命令：${cmd}`,
    );
  }

  // 檢查 keybindings
  for (const kb of pkg.contributes.keybindings) {
    assert.ok(
      declaredCommands.has(kb.command),
      `keybindings 引用了未宣告的命令：${kb.command}`,
    );
  }

  // 檢查 menus
  for (const [menuName, entries] of Object.entries(pkg.contributes.menus)) {
    for (const item of /** @type {any[]} */ (entries)) {
      assert.ok(
        declaredCommands.has(item.command),
        `menus.${menuName} 引用了未宣告的命令：${item.command}`,
      );
    }
  }
});

test('Webview HTML 與前端腳本所有 getElementById 節點完全對應且符合無障礙／CSP 規範', () => {
  const htmlModuleSource = fs.readFileSync(path.join(ROOT, 'src', 'webviewHtml.js'), 'utf8');
  const webviewJsSource = fs.readFileSync(path.join(ROOT, 'media', 'webview.js'), 'utf8');

  // 擷取 media/webview.js 中所有 document.getElementById('...')
  const idRefs = Array.from(webviewJsSource.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)).map((m) => m[1]);
  assert.ok(idRefs.length >= 40);

  for (const id of idRefs) {
    assert.ok(
      htmlModuleSource.includes(`id="${id}"`),
      `src/webviewHtml.js 缺少對應的 DOM ID：#${id}`,
    );
  }

  // 驗證無 inline onclick / style 違反 CSP，且原生 <dialog> 未誤加 role="dialog" 或 aria-modal
  assert.equal(/\bonclick\s*=/i.test(htmlModuleSource), false, '不應使用 inline onclick');
  assert.equal(/\bstyle\s*=/i.test(htmlModuleSource), false, '不應使用 inline style 違反 CSP');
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
  for (const card of demoDeck.cards) {
    assert.ok(card.id);
    assert.ok(card.title);
    assert.ok(card.content);
    assert.ok(card.createdAt);
    assert.ok(card.updatedAt);
  }
});
