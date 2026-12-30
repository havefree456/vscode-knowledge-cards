// @ts-check
'use strict';

/** @typedef {import('./deckModel').KnowledgeCard} KnowledgeCard */

/**
 * @typedef {object} IndexedCardEntry
 * @property {KnowledgeCard} card
 * @property {string} deckUri
 * @property {string} deckName
 * @property {string} deckPath
 */

/**
 * @typedef {object} RankedCardResult
 * @property {IndexedCardEntry} entry
 * @property {number} score
 * @property {string[]} matchedTerms
 */

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'to', 'of', 'in', 'on', 'for', 'and', 'or',
  'with', 'how', 'what', 'why', 'when', 'where', 'which', 'can', 'could', 'should', 'would', 'do', 'does',
  '請問', '什麼', '如何', '怎麼', '怎樣', '為什麼', '為何', '哪些', '哪個', '可以', '能夠', '是否',
  '嗎', '呢', '吧', '啊', '的', '了', '在', '是', '有', '與', '和', '及', '或', '把', '將', '跟',
  '裡', '中', '上', '下', '這個', '那個', '一下', '告訴', '說明', '解釋', '幫我', '我想', '知道',
]);

/**
 * 將程式碼與英文單字拆解出完整詞與駝峰／底線子詞，並將中文拆解為雙字詞 (Bigram) 與單字詞 (Unigram)
 * @param {string} text
 * @returns {Map<string, number>} token -> 累計權重詞頻
 */
function extractWeightedTokens(text) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  if (!text || typeof text !== 'string') {
    return counts;
  }

  /**
   * @param {string} rawToken
   * @param {number} weight
   */
  const addToken = (rawToken, weight) => {
    const tok = rawToken.toLowerCase().trim();
    if (!tok) return;
    const stopPenalty = STOPWORDS.has(tok) ? 0.12 : 1.0;
    const effective = weight * stopPenalty;
    counts.set(tok, (counts.get(tok) ?? 0) + effective);
  };

  // 1. 擷取拉丁字母／數字／程式碼識別字
  const latinMatches = text.match(/[A-Za-z0-9_+#.-]{2,}/g) ?? [];
  for (const word of latinMatches) {
    const clean = word.replace(/^[.-]+|[.-]+$/g, '');
    if (!clean) continue;
    addToken(clean, 1.0);

    // 拆解 camelCase / PascalCase / snake_case / kebab-case
    const parts = clean
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .split(/[_\-./+#\s]+/)
      .filter((p) => p.length >= 2);
    if (parts.length > 1) {
      for (const part of parts) {
        addToken(part, 0.75);
      }
    }
  }

  // 2. 擷取中日韓漢字區段（同時建立 Bigram 與較低權重 Unigram）
  const cjkRuns = text.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]+/g) ?? [];
  for (const run of cjkRuns) {
    const chars = Array.from(run);
    if (chars.length === 1) {
      addToken(chars[0], 0.55);
      continue;
    }
    for (let i = 0; i < chars.length - 1; i++) {
      const bigram = chars[i] + chars[i + 1];
      addToken(bigram, 1.0);
    }
    // 三字詞補充提升專有名詞精準度（如「知識卡」、「事件迴」）
    for (let i = 0; i < chars.length - 2; i++) {
      const trigram = chars[i] + chars[i + 1] + chars[i + 2];
      addToken(trigram, 1.15);
    }
    for (const ch of chars) {
      addToken(ch, 0.28);
    }
  }

  return counts;
}

/**
 * 從問題中抽取較具意義的連續關鍵片語，用於精確子字串加分
 * @param {string} query
 * @returns {string[]}
 */
function extractQueryPhrases(query) {
  if (!query) return [];
  const stripped = query
    .toLowerCase()
    .replace(/(請問|幫我|告訴我|說明一下|解釋一下|是什麼|有什麼差別|有什麼差異|怎麼用|如何)/g, ' ')
    .trim();
  const segments = stripped
    .split(/[\s,，。？?！!、;；:：()（）「」『』"'`]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && !STOPWORDS.has(s));
  return Array.from(new Set(segments));
}

/**
 * 使用支援中英程式碼的欄位加權 BM25 對知識卡進行相關度排序
 * @param {string} query
 * @param {IndexedCardEntry[]} entries
 * @param {{ limit?: number, minScore?: number }} [options]
 * @returns {RankedCardResult[]}
 */
function rankKnowledgeCards(query, entries, options = {}) {
  const limit = options.limit ?? 20;
  const minScore = options.minScore ?? 0;

  if (!Array.isArray(entries) || entries.length === 0) {
    return [];
  }

  const queryTokens = extractWeightedTokens(query);
  const queryPhrases = extractQueryPhrases(query);

  if (queryTokens.size === 0) {
    return entries.slice(0, limit).map((entry) => ({
      entry,
      score: entry.card.pinned ? 0.2 : 0.1,
      matchedTerms: [],
    }));
  }

  // 為每張卡片建立欄位加權後的詞頻向量
  const docs = entries.map((entry) => {
    const { card, deckName } = entry;
    /** @type {Map<string, number>} */
    const tfMap = new Map();

    /**
     * @param {string} fieldText
     * @param {number} fieldWeight
     */
    const mergeField = (fieldText, fieldWeight) => {
      const tokens = extractWeightedTokens(fieldText);
      for (const [tok, count] of tokens) {
        tfMap.set(tok, (tfMap.get(tok) ?? 0) + count * fieldWeight);
      }
    };

    mergeField(card.title, 3.6);
    mergeField(card.tags.join(' '), 3.2);
    mergeField(card.content, 1.4);
    mergeField(card.source, 1.1);
    mergeField(deckName, 0.9);

    let docLen = 0;
    for (const val of tfMap.values()) {
      docLen += val;
    }

    return {
      entry,
      tfMap,
      docLen: Math.max(docLen, 1),
      titleLower: card.title.toLowerCase(),
      tagsLower: card.tags.join(' ').toLowerCase(),
      contentLower: card.content.toLowerCase(),
    };
  });

  const N = docs.length;
  const avgDocLen = docs.reduce((sum, d) => sum + d.docLen, 0) / N;

  // 計算每個查詢 token 的 Document Frequency
  /** @type {Map<string, number>} */
  const dfMap = new Map();
  for (const tok of queryTokens.keys()) {
    let df = 0;
    for (const doc of docs) {
      if (doc.tfMap.has(tok)) df += 1;
    }
    dfMap.set(tok, df);
  }

  const k1 = 1.5;
  const b = 0.72;

  /** @type {RankedCardResult[]} */
  const results = [];

  for (const doc of docs) {
    let score = 0;
    /** @type {string[]} */
    const matchedTerms = [];

    for (const [tok, qWeight] of queryTokens) {
      const tf = doc.tfMap.get(tok) ?? 0;
      if (tf <= 0) continue;

      const df = dfMap.get(tok) ?? 0;
      const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
      const tfNorm = (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (doc.docLen / avgDocLen)));
      score += idf * tfNorm * qWeight;

      if (tok.length >= 2 && !STOPWORDS.has(tok) && matchedTerms.length < 8) {
        matchedTerms.push(tok);
      }
    }

    // 連續片語精確命中加分
    for (const phrase of queryPhrases) {
      if (doc.titleLower.includes(phrase)) {
        score += 3.5;
      } else if (doc.tagsLower.includes(phrase)) {
        score += 2.6;
      } else if (doc.contentLower.includes(phrase)) {
        score += 1.4;
      }
    }

    if (score > 0 && doc.entry.card.pinned) {
      score += 0.15;
    }

    if (score >= minScore) {
      results.push({
        entry: doc.entry,
        score: Number(score.toFixed(4)),
        matchedTerms,
      });
    }
  }

  results.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (a.entry.card.pinned !== b.entry.card.pinned) {
      return a.entry.card.pinned ? -1 : 1;
    }
    return Date.parse(b.entry.card.updatedAt) - Date.parse(a.entry.card.updatedAt);
  });

  return results.slice(0, limit);
}

/**
 * 產生提供給 AI 大模型進行第一階段語意篩選的精簡卡片目錄
 * @param {IndexedCardEntry[]} candidates
 * @param {number} [maxSnippetLength]
 * @returns {{ catalogText: string, refMap: Map<string, IndexedCardEntry> }}
 */
function buildCompactCatalogForLlm(candidates, maxSnippetLength = 200) {
  /** @type {Map<string, IndexedCardEntry>} */
  const refMap = new Map();
  const lines = candidates.map((item, idx) => {
    const refId = `C${idx + 1}`;
    refMap.set(refId, item);
    const snippet = item.card.content
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxSnippetLength);
    const tagStr = item.card.tags.length > 0 ? ` [${item.card.tags.join(', ')}]` : '';
    return `[${refId}] 卡庫:${item.deckName} | 標題:${item.card.title}${tagStr} | 摘要:${snippet}`;
  });

  return {
    catalogText: lines.join('\n'),
    refMap,
  };
}

/**
 * 解析 AI 大模型回傳的選取知識卡代號清單（容錯處理 Markdown code block 與額外說明文字）
 * @param {string} rawOutput
 * @param {Set<string>} validRefIds
 * @returns {{ selectedRefIds: string[], reason: string, parsedOk: boolean }}
 */
function parseLlmSelectedIds(rawOutput, validRefIds) {
  if (!rawOutput || typeof rawOutput !== 'string') {
    return { selectedRefIds: [], reason: '', parsedOk: false };
  }

  const trimmed = rawOutput.trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidateJson = fenceMatch ? fenceMatch[1].trim() : trimmed;

  // 嘗試擷取第一個 {...} 區塊
  const objMatch = candidateJson.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try {
      const parsed = JSON.parse(objMatch[0]);
      if (parsed && typeof parsed === 'object') {
        const rawIds = Array.isArray(parsed.selectedIds)
          ? parsed.selectedIds
          : (Array.isArray(parsed.ids) ? parsed.ids : []);
        /** @type {string[]} */
        const cleanIds = [];
        for (const id of rawIds) {
          const norm = String(id).trim().toUpperCase();
          if (validRefIds.has(norm) && !cleanIds.includes(norm)) {
            cleanIds.push(norm);
          }
        }
        const reason = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
        return { selectedRefIds: cleanIds, reason, parsedOk: true };
      }
    } catch {
      // 繼續使用正則擷取 fallback
    }
  }

  // Fallback：從輸出文字中比對有效的 C1, C2... 代號
  const matches = trimmed.toUpperCase().match(/\bC\d+\b/g) ?? [];
  /** @type {string[]} */
  const fallbackIds = [];
  for (const m of matches) {
    if (validRefIds.has(m) && !fallbackIds.includes(m)) {
      fallbackIds.push(m);
    }
  }

  return {
    selectedRefIds: fallbackIds,
    reason: '',
    parsedOk: fallbackIds.length > 0,
  };
}

module.exports = {
  extractWeightedTokens,
  extractQueryPhrases,
  rankKnowledgeCards,
  buildCompactCatalogForLlm,
  parseLlmSelectedIds,
};
