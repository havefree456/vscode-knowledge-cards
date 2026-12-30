// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeTablesInText,
  displayWidth,
} = require('../media/tableNormalizer');

test('Claude Code CLI 圓角框線且含多行折行儲存格的表格可自動合併並對齊為 GFM 表格', () => {
  const claudeBoxTable = [
    '以下是訊號整理：',
    '',
    '  ╭───────────┬───────┬────────────────────────╮',
    '  │ 訊號名稱  │ 寬度  │ 功能說明               │',
    '  ├───────────┼───────┼────────────────────────┤',
    '  │ axi_awid  │ 4-bit │ 寫入位址通道交易識別   │',
    '  │           │       │ 碼（Master 產生）      │',
    '  ├───────────┼───────┼────────────────────────┤',
    '  │ axi_wvalid│ 1-bit │ Write data valid       │',
    '  │           │       │ handshake signal       │',
    '  ╰───────────┴───────┴────────────────────────╯',
    '',
    '請參考上述規格。',
  ].join('\n');

  const res = normalizeTablesInText(claudeBoxTable);
  assert.equal(res.changed, true);
  // 確認漢字折行合併無多餘空白，英文折行合併保留單一空白
  assert.match(res.text, /寫入位址通道交易識別碼（Master 產生）/);
  assert.match(res.text, /Write data valid handshake signal/);
  assert.equal(res.text.includes('╭'), false);

  // 確認對齊後的每一列視覺寬度完全相等（等寬字型下直線完全對齊）
  const tableLines = res.text.split('\n').filter((l) => l.startsWith('|'));
  assert.equal(tableLines.length, 4);
  const widths = tableLines.map((l) => displayWidth(l));
  assert.equal(widths[0], widths[1]);
  assert.equal(widths[1], widths[2]);
  assert.equal(widths[2], widths[3]);
});

test('終端機視窗過窄造成單列被硬斷成兩行時也能自動接回', () => {
  const hardWrapped = [
    '┌──────────┬────────────────────────┐',
    '│ 暫存器   │ 用途                   │',
    '├──────────┼────────────────────────┤',
    '│ CTRL_REG │ 控制啟動與時脈除頻設定',
    '暫存器 │',
    '└──────────┴────────────────────────┘',
  ].join('\n');

  const res = normalizeTablesInText(hardWrapped);
  assert.equal(res.changed, true);
  assert.match(res.text, /\| CTRL_REG \| 控制啟動與時脈除頻設定暫存器 \|/);
});

test('ChipAgents / EDA 底線對齊報表與 TSV 表格轉換（且不影響程式碼區塊內的框線圖）', () => {
  const edaReport = [
    'Signal        Width   Direction   Description',
    '-----------   -----   ---------   --------------------',
    'clk_core      1       input       Main core clock',
    'rst_async_n   1       input       Active-low reset',
  ].join('\n');

  const edaRes = normalizeTablesInText(edaReport);
  assert.equal(edaRes.changed, true);
  assert.match(edaRes.text, /\| clk_core\s+\| 1\s+\| input\s+\| Main core clock\s+\|/);

  const tsv = '欄位\t型別\t預設值\nenable\tbool\ttrue\ncount\tint\t0';
  const tsvRes = normalizeTablesInText(tsv);
  assert.equal(tsvRes.changed, true);
  assert.match(tsvRes.text, /\| enable \| bool \| true\s+\|/);

  // ``` 程式碼區塊內的 ASCII 框線圖必須原封不動保留
  const fencedAscii = '```text\n+---+---+\n| A | B |\n+---+---+\n```';
  const fencedRes = normalizeTablesInText(fencedAscii);
  assert.equal(fencedRes.changed, false);
  assert.equal(fencedRes.text, fencedAscii);
});
