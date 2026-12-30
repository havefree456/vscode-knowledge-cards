// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createSampleDeckData } = require('../src/deckModel');
const {
  rankKnowledgeCards,
  buildCompactCatalogForLlm,
  parseLlmSelectedIds,
} = require('../src/retriever');

function buildSampleEntries() {
  const deck = createSampleDeckData('2026-12-30T01:00:00.000Z');
  return deck.cards.map((card) => ({
    card,
    deckUri: 'file:///workspace/sample.kcards',
    deckName: deck.library.name,
    deckPath: 'sample.kcards',
  }));
}

test('rankKnowledgeCards 能準確檢索中文、英文與程式碼關鍵字問題', () => {
  const entries = buildSampleEntries();

  const gitRanked = rankKnowledgeCards('請問 git restore 跟 git revert 撤銷修改有什麼差別？', entries);
  assert.ok(gitRanked.length > 0);
  assert.match(gitRanked[0].entry.card.title, /Git 撤銷修改/);
  assert.ok(gitRanked[0].score > gitRanked[1].score);

  const jsRanked = rankKnowledgeCards('Promise microtask 與 setTimeout 執行順序', entries);
  assert.ok(jsRanked.length > 0);
  assert.match(jsRanked[0].entry.card.title, /Event Loop/);

  const bm25Ranked = rankKnowledgeCards('文件長度正規化與詞頻飽和是什麼演算法？', entries);
  assert.ok(bm25Ranked.length > 0);
  assert.match(bm25Ranked[0].entry.card.title, /BM25/);
});

test('buildCompactCatalogForLlm 與 parseLlmSelectedIds 支援標準 JSON、Code Fence 與容錯解析', () => {
  const entries = buildSampleEntries();
  const { catalogText, refMap } = buildCompactCatalogForLlm(entries, 120);

  assert.match(catalogText, /\[C1\]/);
  assert.match(catalogText, /\[C2\]/);
  assert.equal(refMap.size, entries.length);

  const validIds = new Set(refMap.keys());

  const fencedOutput = '```json\n{"selectedIds": ["c2", "C1", "C99"], "reason": "與事件迴圈及版本控管相關"}\n```';
  const parsed1 = parseLlmSelectedIds(fencedOutput, validIds);
  assert.equal(parsed1.parsedOk, true);
  assert.deepEqual(parsed1.selectedRefIds, ['C2', 'C1']);
  assert.equal(parsed1.reason, '與事件迴圈及版本控管相關');

  const emptyPick = '{"selectedIds": [], "reason": "無相關知識卡"}';
  const parsed2 = parseLlmSelectedIds(emptyPick, validIds);
  assert.equal(parsed2.parsedOk, true);
  assert.deepEqual(parsed2.selectedRefIds, []);

  const looseText = '最相關的知識卡是 C3 與 C1。';
  const parsed3 = parseLlmSelectedIds(looseText, validIds);
  assert.equal(parsed3.parsedOk, true);
  assert.deepEqual(parsed3.selectedRefIds, ['C3', 'C1']);
});
