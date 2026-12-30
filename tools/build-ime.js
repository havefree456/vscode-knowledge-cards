#!/usr/bin/env node
'use strict';

/**
 * 將 src/ime/ 下的離線中文輸入法模組打包為單一 Webview 腳本 media/ime.js（零外部套件依賴）
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const IME_ROOT = path.join(ROOT, 'src', 'ime');

function bundle(entryRel) {
  const mods = new Map();

  const visit = (file) => {
    const id = path.relative(IME_ROOT, file).replace(/\\/g, '/');
    if (mods.has(id)) return id;
    mods.set(id, '');
    const code = fs.readFileSync(file, 'utf8').replace(/require\('(\.[^']+)'\)/g, (_, rel) => {
      const target = path.join(path.dirname(file), rel.endsWith('.js') ? rel : `${rel}.js`);
      return `require('${visit(target)}')`;
    });
    mods.set(id, code);
    return id;
  };

  const mainId = visit(path.join(IME_ROOT, entryRel));
  const defs = [...mods].map(([id, code]) => `'${id}': function (module, exports, require) {\n${code}\n}`);

  return `// @ts-nocheck
/* 由 tools/build-ime.js 自動打包自 src/ime/，請勿直接手動編輯此產物 */
'use strict';
(() => {
const defs = {\n${defs.join(',\n')}\n};
const cache = {};
const load = (id) => {
  if (!cache[id]) {
    const m = (cache[id] = { exports: {} });
    defs[id](m, m.exports, load);
  }
  return cache[id].exports;
};
load('${mainId}');
})();
`;
}

const outPath = path.join(ROOT, 'media', 'ime.js');
const bundled = bundle('content/webviewController.js');
fs.writeFileSync(outPath, bundled, 'utf8');
console.log(`Built ${outPath} (${(Buffer.byteLength(bundled, 'utf8') / 1024).toFixed(1)} KB)`);
