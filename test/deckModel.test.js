// @ts-check
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  KCARDS_FORMAT,
  KCARDS_VERSION,
  createEmptyDeck,
  parseDeckJson,
  serializeDeck,
  updateDeckMeta,
  addCardToDeck,
  updateCardInDeck,
  deleteCardFromDeck,
  transferCardBetweenDecks,
  createSampleDeckData,
  ensureKcardsFileName,
  parseTagsInput,
} = require('../src/deckModel');

test('createEmptyDeck 與 serializeDeck / parseDeckJson 往返一致', () => {
  const t0 = '2026-12-30T01:00:00.000Z';
  const deck = createEmptyDeck({
    name: '演算法學習卡庫',
    description: '圖論與動態規劃筆記',
    now: t0,
  });

  assert.equal(deck.format, KCARDS_FORMAT);
  assert.equal(deck.version, KCARDS_VERSION);
  assert.equal(deck.library.name, '演算法學習卡庫');
  assert.equal(deck.library.description, '圖論與動態規劃筆記');
  assert.equal(deck.library.createdAt, t0);
  assert.equal(deck.library.updatedAt, t0);
  assert.deepEqual(deck.cards, []);

  const raw = serializeDeck(deck);
  const reparsed = parseDeckJson(raw, '備用名稱');
  assert.deepEqual(reparsed, deck);
});

test('空白檔案可平滑初始化為有效知識卡庫，損壞 JSON 則拋出 DeckParseError', () => {
  const deck = parseDeckJson('   ', '空白卡庫', '2026-12-30T01:00:00.000Z');
  assert.equal(deck.library.name, '空白卡庫');
  assert.equal(deck.cards.length, 0);

  assert.throws(
    () => parseDeckJson('{ invalid json ', '錯誤卡庫'),
    (err) => err instanceof Error && err.name === 'DeckParseError',
  );
});

test('知識卡新增、編輯（保留建立時間並更新上次修改時間）與刪除', () => {
  const t0 = '2026-12-30T01:00:00.000Z';
  const t1 = '2026-12-30T02:00:00.000Z';
  const t2 = '2026-12-30T03:30:00.000Z';

  let deck = createEmptyDeck({ name: '前端筆記', now: t0 });

  const added = addCardToDeck(
    deck,
    {
      title: '原生 dialog 元素用法',
      content: '使用 `dialog.showModal()` 開啟模態對話框。',
      tags: 'HTML, 無障礙, #HTML',
      source: 'docs/modal.md:10',
      pinned: true,
    },
    t1,
  );
  deck = added.deck;

  assert.equal(deck.cards.length, 1);
  assert.equal(deck.library.updatedAt, t1);
  assert.equal(added.card.title, '原生 dialog 元素用法');
  assert.deepEqual(added.card.tags, ['HTML', '無障礙']);
  assert.equal(added.card.createdAt, t1);
  assert.equal(added.card.updatedAt, t1);

  // 編輯內容後：createdAt 維持 t1，updatedAt 更新為 t2
  const edited = updateCardInDeck(
    deck,
    added.card.id,
    {
      title: '原生 <dialog> 模態對話框最佳實踐',
      content: '使用 `showModal()` 並搭配 `<form method="dialog">` 關閉。',
    },
    t2,
  );
  deck = edited.deck;
  assert.ok(edited.card);
  assert.equal(edited.card.createdAt, t1);
  assert.equal(edited.card.updatedAt, t2);
  assert.equal(edited.card.title, '原生 <dialog> 模態對話框最佳實踐');

  // 若內容完全未變動，不應無故推進卡片的 updatedAt
  const unchanged = updateCardInDeck(
    deck,
    added.card.id,
    { title: '原生 <dialog> 模態對話框最佳實踐' },
    '2026-12-30T05:00:00.000Z',
  );
  assert.equal(unchanged.card?.updatedAt, t2);

  // 刪除知識卡
  const deleted = deleteCardFromDeck(deck, added.card.id, '2026-12-30T06:00:00.000Z');
  assert.equal(deleted.deck.cards.length, 0);
  assert.equal(deleted.removedCard?.id, added.card.id);
});

test('跨知識卡庫移動知識卡 (transferCardBetweenDecks) 與更新卡庫資訊', () => {
  const t0 = '2026-12-30T01:00:00.000Z';
  const tMove = '2026-12-30T04:00:00.000Z';

  const source0 = createEmptyDeck({ name: '暫存收件匣', now: t0 });
  const target0 = createEmptyDeck({ name: '資料庫專題', now: t0 });

  const { deck: sourceWithCard, card } = addCardToDeck(
    source0,
    {
      title: 'SQLite B-Tree 索引原理',
      content: '複合索引遵循最左前綴原則。',
      tags: ['SQLite', 'Database'],
    },
    '2026-12-30T02:00:00.000Z',
  );

  const moved = transferCardBetweenDecks(sourceWithCard, target0, card.id, tMove);
  assert.ok(moved.movedCard);
  assert.equal(moved.sourceDeck.cards.length, 0);
  assert.equal(moved.targetDeck.cards.length, 1);
  assert.equal(moved.targetDeck.cards[0].title, 'SQLite B-Tree 索引原理');
  // 卡片本身建立與上次修改時間完整保留
  assert.equal(moved.targetDeck.cards[0].createdAt, '2026-12-30T02:00:00.000Z');
  assert.equal(moved.targetDeck.cards[0].updatedAt, '2026-12-30T02:00:00.000Z');
  // 兩個卡庫的 updatedAt 皆更新為搬移時間
  assert.equal(moved.sourceDeck.library.updatedAt, tMove);
  assert.equal(moved.targetDeck.library.updatedAt, tMove);

  const renamedTarget = updateDeckMeta(
    moved.targetDeck,
    { name: 'SQLite 與資料庫核心', description: '索引與交易隔離等級' },
    '2026-12-30T05:00:00.000Z',
  );
  assert.equal(renamedTarget.library.name, 'SQLite 與資料庫核心');
  assert.equal(renamedTarget.library.description, '索引與交易隔離等級');
});

test('ensureKcardsFileName、parseTagsInput 與範例卡庫產生器', () => {
  assert.equal(ensureKcardsFileName('my-notes'), 'my-notes.kcards');
  assert.equal(ensureKcardsFileName('study.KCARDS'), 'study.kcards');
  assert.equal(ensureKcardsFileName('a/b:c*d'), 'a-b-c-d.kcards');
  assert.deepEqual(parseTagsInput('Git， 版本控管、CLI, git'), ['Git', '版本控管', 'CLI']);

  const sample = createSampleDeckData('2026-12-30T01:00:00.000Z');
  assert.ok(sample.cards.length >= 3);
});
