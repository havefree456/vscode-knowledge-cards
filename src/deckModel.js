// @ts-check
'use strict';

const crypto = require('crypto');

const KCARDS_EXT = '.kcards';
const KCARDS_FORMAT = 'vscode-knowledge-cards';
const KCARDS_VERSION = 1;

/**
 * @typedef {object} KnowledgeCard
 * @property {string} id
 * @property {string} title
 * @property {string} content
 * @property {string[]} tags
 * @property {string} source
 * @property {boolean} pinned
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {object} KnowledgeLibraryMeta
 * @property {string} id
 * @property {string} name
 * @property {string} description
 * @property {string} createdAt
 * @property {string} updatedAt
 */

/**
 * @typedef {object} KnowledgeDeck
 * @property {string} format
 * @property {number} version
 * @property {KnowledgeLibraryMeta} library
 * @property {KnowledgeCard[]} cards
 */

/**
 * @param {string} [prefix]
 * @returns {string}
 */
function generateId(prefix = 'id') {
  const uuid = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : crypto.randomBytes(16).toString('hex');
  return `${prefix}_${uuid}`;
}

/**
 * @param {unknown} value
 * @param {string} fallbackIso
 * @returns {string}
 */
function normalizeIsoTimestamp(value, fallbackIso) {
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  return fallbackIso;
}

/**
 * 將字串或陣列標籤正規化為不重複的非空字串陣列
 * @param {unknown} input
 * @returns {string[]}
 */
function parseTagsInput(input) {
  /** @type {string[]} */
  let rawList = [];
  if (Array.isArray(input)) {
    rawList = input.map((item) => (typeof item === 'string' ? item : String(item ?? '')));
  } else if (typeof input === 'string') {
    rawList = input.split(/[,，、;；\n]+/);
  }
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const result = [];
  for (const item of rawList) {
    const clean = item.trim().replace(/^#+/, '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  }
  return result;
}

/**
 * @param {unknown} raw
 * @param {string} fallbackIso
 * @returns {KnowledgeCard}
 */
function normalizeCard(raw, fallbackIso) {
  const obj = raw && typeof raw === 'object' ? /** @type {Record<string, unknown>} */ (raw) : {};
  const createdAt = normalizeIsoTimestamp(obj.createdAt, fallbackIso);
  const updatedAt = normalizeIsoTimestamp(obj.updatedAt, createdAt);
  return {
    ...obj,
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : generateId('card'),
    title: typeof obj.title === 'string' ? obj.title : String(obj.title ?? '未命名知識卡'),
    content: typeof obj.content === 'string' ? obj.content : String(obj.content ?? ''),
    tags: parseTagsInput(obj.tags),
    source: typeof obj.source === 'string' ? obj.source : '',
    pinned: Boolean(obj.pinned),
    createdAt,
    updatedAt,
  };
}

/**
 * 建立全新的空白知識卡庫物件
 * @param {{ name: string, description?: string, now?: string }} options
 * @returns {KnowledgeDeck}
 */
function createEmptyDeck(options) {
  const now = options.now ?? new Date().toISOString();
  const name = (options.name || '未命名知識卡庫').trim() || '未命名知識卡庫';
  return {
    format: KCARDS_FORMAT,
    version: KCARDS_VERSION,
    library: {
      id: generateId('lib'),
      name,
      description: typeof options.description === 'string' ? options.description.trim() : '',
      createdAt: now,
      updatedAt: now,
    },
    cards: [],
  };
}

/**
 * 解析 .kcards 純文字 JSON 內容並正規化欄位
 * @param {string} rawText
 * @param {string} [fallbackName]
 * @param {string} [nowIso]
 * @returns {KnowledgeDeck}
 */
function parseDeckJson(rawText, fallbackName = '知識卡庫', nowIso) {
  const now = nowIso ?? new Date().toISOString();
  const trimmed = typeof rawText === 'string' ? rawText.trim() : '';
  if (!trimmed) {
    return createEmptyDeck({ name: fallbackName, now });
  }

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const syntaxError = new Error(`知識卡庫 JSON 格式無法解析：${message}`);
    syntaxError.name = 'DeckParseError';
    throw syntaxError;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const structError = new Error('知識卡庫根節點必須為 JSON 物件。');
    structError.name = 'DeckParseError';
    throw structError;
  }

  const root = /** @type {Record<string, unknown>} */ (parsed);
  const rawLib = root.library && typeof root.library === 'object' && !Array.isArray(root.library)
    ? /** @type {Record<string, unknown>} */ (root.library)
    : {};

  const libCreatedAt = normalizeIsoTimestamp(rawLib.createdAt ?? root.createdAt, now);
  const libUpdatedAt = normalizeIsoTimestamp(rawLib.updatedAt ?? root.updatedAt, libCreatedAt);
  const libName = typeof rawLib.name === 'string' && rawLib.name.trim()
    ? rawLib.name.trim()
    : (typeof root.name === 'string' && root.name.trim() ? root.name.trim() : fallbackName);

  const rawCards = Array.isArray(root.cards) ? root.cards : [];
  const seenIds = new Set();
  const cards = rawCards.map((item) => {
    const card = normalizeCard(item, libCreatedAt);
    if (seenIds.has(card.id)) {
      card.id = generateId('card');
    }
    seenIds.add(card.id);
    return card;
  });

  return {
    ...root,
    format: KCARDS_FORMAT,
    version: KCARDS_VERSION,
    library: {
      ...rawLib,
      id: typeof rawLib.id === 'string' && rawLib.id.trim() ? rawLib.id.trim() : generateId('lib'),
      name: libName,
      description: typeof rawLib.description === 'string' ? rawLib.description : '',
      createdAt: libCreatedAt,
      updatedAt: libUpdatedAt,
    },
    cards,
  };
}

/**
 * 將知識卡庫序列化為易讀的 2 空白縮排 JSON 純文字
 * @param {KnowledgeDeck} deck
 * @returns {string}
 */
function serializeDeck(deck) {
  return `${JSON.stringify(deck, null, 2)}\n`;
}

/**
 * 更新知識卡庫的名稱與說明
 * @param {KnowledgeDeck} deck
 * @param {{ name?: string, description?: string }} patch
 * @param {string} [nowIso]
 * @returns {KnowledgeDeck}
 */
function updateDeckMeta(deck, patch, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  const nextName = typeof patch.name === 'string' && patch.name.trim()
    ? patch.name.trim()
    : deck.library.name;
  const nextDesc = typeof patch.description === 'string'
    ? patch.description.trim()
    : deck.library.description;

  return {
    ...deck,
    library: {
      ...deck.library,
      name: nextName,
      description: nextDesc,
      updatedAt: now,
    },
  };
}

/**
 * 新增一張知識卡至知識卡庫
 * @param {KnowledgeDeck} deck
 * @param {{ id?: string, title: string, content?: string, tags?: string[] | string, source?: string, pinned?: boolean }} input
 * @param {string} [nowIso]
 * @returns {{ deck: KnowledgeDeck, card: KnowledgeCard }}
 */
function addCardToDeck(deck, input, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  const title = (input.title || '').trim() || '未命名知識卡';
  /** @type {KnowledgeCard} */
  const card = {
    id: typeof input.id === 'string' && input.id.trim() ? input.id.trim() : generateId('card'),
    title,
    content: typeof input.content === 'string' ? input.content : '',
    tags: parseTagsInput(input.tags),
    source: typeof input.source === 'string' ? input.source.trim() : '',
    pinned: Boolean(input.pinned),
    createdAt: now,
    updatedAt: now,
  };

  const nextDeck = {
    ...deck,
    library: {
      ...deck.library,
      updatedAt: now,
    },
    cards: [card, ...deck.cards],
  };

  return { deck: nextDeck, card };
}

/**
 * 編輯知識卡庫內的指定知識卡（保留建立時間，更新上次修改時間）
 * @param {KnowledgeDeck} deck
 * @param {string} cardId
 * @param {{ title?: string, content?: string, tags?: string[] | string, source?: string, pinned?: boolean }} patch
 * @param {string} [nowIso]
 * @returns {{ deck: KnowledgeDeck, card: KnowledgeCard | null }}
 */
function updateCardInDeck(deck, cardId, patch, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  /** @type {KnowledgeCard | null} */
  let updatedCard = null;

  const nextCards = deck.cards.map((card) => {
    if (card.id !== cardId) return card;

    const nextTitle = typeof patch.title === 'string'
      ? (patch.title.trim() || '未命名知識卡')
      : card.title;
    const nextContent = typeof patch.content === 'string' ? patch.content : card.content;
    const nextTags = patch.tags !== undefined ? parseTagsInput(patch.tags) : card.tags;
    const nextSource = typeof patch.source === 'string' ? patch.source.trim() : card.source;
    const nextPinned = typeof patch.pinned === 'boolean' ? patch.pinned : card.pinned;

    const hasChanged =
      nextTitle !== card.title ||
      nextContent !== card.content ||
      nextSource !== card.source ||
      nextPinned !== card.pinned ||
      JSON.stringify(nextTags) !== JSON.stringify(card.tags);

    updatedCard = {
      ...card,
      title: nextTitle,
      content: nextContent,
      tags: nextTags,
      source: nextSource,
      pinned: nextPinned,
      createdAt: card.createdAt,
      updatedAt: hasChanged ? now : card.updatedAt,
    };
    return updatedCard;
  });

  if (!updatedCard) {
    return { deck, card: null };
  }

  return {
    deck: {
      ...deck,
      library: {
        ...deck.library,
        updatedAt: now,
      },
      cards: nextCards,
    },
    card: updatedCard,
  };
}

/**
 * 從知識卡庫刪除指定知識卡
 * @param {KnowledgeDeck} deck
 * @param {string} cardId
 * @param {string} [nowIso]
 * @returns {{ deck: KnowledgeDeck, removedCard: KnowledgeCard | null }}
 */
function deleteCardFromDeck(deck, cardId, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  const target = deck.cards.find((c) => c.id === cardId) ?? null;
  if (!target) {
    return { deck, removedCard: null };
  }

  return {
    deck: {
      ...deck,
      library: {
        ...deck.library,
        updatedAt: now,
      },
      cards: deck.cards.filter((c) => c.id !== cardId),
    },
    removedCard: target,
  };
}

/**
 * 將一張知識卡從來源知識卡庫移動至目標知識卡庫（保留卡片建立與修改時間）
 * @param {KnowledgeDeck} sourceDeck
 * @param {KnowledgeDeck} targetDeck
 * @param {string} cardId
 * @param {string} [nowIso]
 * @returns {{ sourceDeck: KnowledgeDeck, targetDeck: KnowledgeDeck, movedCard: KnowledgeCard | null }}
 */
function transferCardBetweenDecks(sourceDeck, targetDeck, cardId, nowIso) {
  const now = nowIso ?? new Date().toISOString();
  const { deck: nextSource, removedCard } = deleteCardFromDeck(sourceDeck, cardId, now);
  if (!removedCard) {
    return { sourceDeck, targetDeck, movedCard: null };
  }

  const existingCollision = targetDeck.cards.some((c) => c.id === removedCard.id);
  const movedCard = existingCollision
    ? { ...removedCard, id: generateId('card') }
    : { ...removedCard };

  const nextTarget = {
    ...targetDeck,
    library: {
      ...targetDeck.library,
      updatedAt: now,
    },
    cards: [movedCard, ...targetDeck.cards],
  };

  return {
    sourceDeck: nextSource,
    targetDeck: nextTarget,
    movedCard,
  };
}

/**
 * 建立範例學習知識卡庫，方便使用者立即體驗卡片管理與 AI 檢索問答
 * @param {string} [nowIso]
 * @returns {KnowledgeDeck}
 */
function createSampleDeckData(nowIso) {
  const now = nowIso ?? new Date().toISOString();
  let deck = createEmptyDeck({
    name: '程式開發學習筆記（範例）',
    description: '收錄 JavaScript 非同步機制、Git 版本控管與資料結構重點的範例知識卡庫',
    now,
  });

  const sampleCards = [
    {
      title: 'Git 撤銷修改：git restore 與 git revert 差異',
      content: [
        '在日常版本控管中，根據「是否已經 commit」選擇不同指令：',
        '',
        '- **`git restore <file>`**：丟棄工作目錄尚未暫存（unstaged）的變更，回復到最近一次暫存或 commit 的狀態。',
        '- **`git restore --staged <file>`**：將檔案從暫存區移出（unstage），但保留工作目錄的修改內容。',
        '- **`git revert <commit>`**：建立一個**新的反向 commit** 來抵銷指定 commit 的變更，不會改寫既有歷史紀錄，適合已推送到團隊分支的修改。',
      ].join('\n'),
      tags: ['Git', '版本控管', 'CLI'],
      source: 'docs/git-workflow.md',
      pinned: true,
    },
    {
      title: 'JavaScript Event Loop：Microtask 與 Macrotask 執行順序',
      content: [
        '瀏覽器與 Node.js 的事件迴圈在每一個 Macrotask（如 `setTimeout`、I/O callback）結束後，會**先清空整個 Microtask Queue** 才會進到下一個 Macrotask：',
        '',
        '1. **同步程式碼（Call Stack）** 最優先執行。',
        '2. **Microtasks**：`Promise.then / catch / finally`、`queueMicrotask`、`MutationObserver`。',
        '3. **Macrotasks（Tasks）**：`setTimeout`、`setInterval`、`MessageChannel`。',
        '',
        '```js',
        'console.log("1: sync");',
        'setTimeout(() => console.log("4: macrotask"), 0);',
        'Promise.resolve().then(() => console.log("3: microtask"));',
        'console.log("2: sync end");',
        '```',
      ].join('\n'),
      tags: ['JavaScript', '非同步', 'EventLoop'],
      source: 'study/async-js.js:1-18',
      pinned: true,
    },
    {
      title: 'BM25 全文檢索計分核心概念',
      content: [
        'BM25（Best Matching 25）是資訊檢索與 RAG 系統常用的詞頻相關度演算法，相較傳統 TF-IDF 有兩個關鍵改進：',
        '',
        '- **詞頻飽和（Term Frequency Saturation，$k_1$ 參數）**：關鍵字在同一篇筆記重複出現多次時，分數增長會逐漸趨緩，不會無上限膨脹。',
        '- **文件長度正規化（Document Length Normalization，$b$ 參數）**：避免篇幅特別長的文章僅因字數多而獲得不公平的高分。',
      ].join('\n'),
      tags: ['演算法', '資訊檢索', 'RAG', 'AI'],
      source: 'notes/information-retrieval.md',
      pinned: false,
    },
  ];

  // 反向加入讓第一張排在最前
  for (let i = sampleCards.length - 1; i >= 0; i--) {
    deck = addCardToDeck(deck, sampleCards[i], now).deck;
  }

  return deck;
}

/**
 * 將檔名轉為安全的 .kcards 檔案名稱
 * @param {string} rawName
 * @returns {string}
 */
function ensureKcardsFileName(rawName) {
  let clean = (rawName || '').trim().replace(/[<>:"/\\|?*\x00-\x1F]/g, '-');
  if (clean.toLowerCase().endsWith(KCARDS_EXT)) {
    clean = clean.slice(0, -KCARDS_EXT.length).trim();
  }
  if (!clean) {
    clean = 'knowledge-deck';
  }
  return `${clean}${KCARDS_EXT}`;
}

module.exports = {
  KCARDS_EXT,
  KCARDS_FORMAT,
  KCARDS_VERSION,
  generateId,
  parseTagsInput,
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
};
