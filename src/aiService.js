// @ts-check
'use strict';

const vscode = require('vscode');
const {
  rankKnowledgeCards,
  buildCompactCatalogForLlm,
  parseLlmSelectedIds,
} = require('./retriever');

/** @typedef {import('./retriever').IndexedCardEntry} IndexedCardEntry */

const SECRET_OPENAI_KEY = 'knowledgeCards.openaiApiKey';
const SECRET_GEMINI_KEY = 'knowledgeCards.geminiApiKey';

/**
 * @typedef {object} RetrievedCardView
 * @property {string} id
 * @property {string} title
 * @property {string} deckName
 * @property {string} deckUri
 * @property {string} deckPath
 * @property {string[]} tags
 * @property {string} source
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string} snippet
 * @property {string} matchedBy
 */

/**
 * @typedef {object} AiQaResponse
 * @property {boolean} aiAvailable
 * @property {string} answer
 * @property {string} providerLabel
 * @property {string} retrievalReason
 * @property {RetrievedCardView[]} retrievedCards
 * @property {number} totalScannedCards
 */

/**
 * 檢查是否指向本機端點（例如 Ollama / LM Studio，不強制需要 API Key）
 * @param {string} baseUrl
 * @returns {boolean}
 */
function isLocalEndpoint(baseUrl) {
  try {
    const u = new URL(baseUrl);
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '::1';
  } catch {
    return false;
  }
}

/**
 * 讀取目前 AI 設定與金鑰狀態
 * @param {vscode.ExtensionContext} context
 */
async function getAiStatus(context) {
  const cfg = vscode.workspace.getConfiguration('knowledgeCards.ai');
  const provider = cfg.get('provider', 'auto');
  const baseUrl = cfg.get('baseUrl', 'https://api.openai.com/v1');
  const model = cfg.get('model', '');
  const maxRetrievedCards = cfg.get('maxRetrievedCards', 6);
  const useLlmRetrieval = cfg.get('useLlmRetrieval', true);

  const openaiKey = (await context.secrets.get(SECRET_OPENAI_KEY)) || process.env.OPENAI_API_KEY || '';
  const geminiKey = (await context.secrets.get(SECRET_GEMINI_KEY)) || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';

  /** @type {string[]} */
  let vscodeModels = [];
  if (vscode.lm && typeof vscode.lm.selectChatModels === 'function') {
    try {
      const models = await vscode.lm.selectChatModels({});
      vscodeModels = models.map((m) => m.name || m.id || m.family);
    } catch {
      vscodeModels = [];
    }
  }

  return {
    provider,
    baseUrl,
    model,
    maxRetrievedCards,
    useLlmRetrieval,
    hasOpenaiKey: Boolean(openaiKey),
    hasGeminiKey: Boolean(geminiKey),
    isLocalOpenai: isLocalEndpoint(baseUrl),
    vscodeModels,
    openaiKey,
    geminiKey,
  };
}

/**
 * 儲存 AI 設定與加密金鑰
 * @param {vscode.ExtensionContext} context
 * @param {{
 *   provider?: string,
 *   baseUrl?: string,
 *   model?: string,
 *   maxRetrievedCards?: number,
 *   useLlmRetrieval?: boolean,
 *   openaiApiKey?: string,
 *   geminiApiKey?: string
 * }} update
 */
async function saveAiConfig(context, update) {
  const cfg = vscode.workspace.getConfiguration('knowledgeCards.ai');
  const target = vscode.ConfigurationTarget.Global;

  if (typeof update.provider === 'string') {
    await cfg.update('provider', update.provider, target);
  }
  if (typeof update.baseUrl === 'string' && update.baseUrl.trim()) {
    await cfg.update('baseUrl', update.baseUrl.trim(), target);
  }
  if (typeof update.model === 'string') {
    await cfg.update('model', update.model.trim(), target);
  }
  if (typeof update.maxRetrievedCards === 'number' && Number.isFinite(update.maxRetrievedCards)) {
    const clamped = Math.max(1, Math.min(20, Math.round(update.maxRetrievedCards)));
    await cfg.update('maxRetrievedCards', clamped, target);
  }
  if (typeof update.useLlmRetrieval === 'boolean') {
    await cfg.update('useLlmRetrieval', update.useLlmRetrieval, target);
  }

  if (typeof update.openaiApiKey === 'string') {
    if (update.openaiApiKey.trim()) {
      await context.secrets.store(SECRET_OPENAI_KEY, update.openaiApiKey.trim());
    } else if (update.openaiApiKey === '') {
      // 傳入空字串不覆蓋，若需清除使用 '__CLEAR__'
    }
  }
  if (update.openaiApiKey === '__CLEAR__') {
    await context.secrets.delete(SECRET_OPENAI_KEY);
  }

  if (typeof update.geminiApiKey === 'string') {
    if (update.geminiApiKey.trim()) {
      await context.secrets.store(SECRET_GEMINI_KEY, update.geminiApiKey.trim());
    }
  }
  if (update.geminiApiKey === '__CLEAR__') {
    await context.secrets.delete(SECRET_GEMINI_KEY);
  }
}

/**
 * 透過 VS Code 內建命令列互動式設定 AI 模型與金鑰
 * @param {vscode.ExtensionContext} context
 */
async function configureAiInteractive(context) {
  const status = await getAiStatus(context);

  const picked = await vscode.window.showQuickPick(
    [
      {
        label: '$(sparkle) 自動選擇 (auto)',
        description: status.provider === 'auto' ? '目前使用中' : '',
        detail: '自動偵測已設定的 API 金鑰、本機 Ollama 或 VS Code 內建語言模型',
        value: 'auto',
      },
      {
        label: '$(hubot) VS Code 內建語言模型 (vscode.lm)',
        description: `${status.vscodeModels.length} 個可用模型${status.provider === 'vscode-lm' ? ' · 目前使用中' : ''}`,
        detail: '使用 VS Code 內建語言模型（例如 GitHub Copilot），無需額外輸入 API Key',
        value: 'vscode-lm',
      },
      {
        label: '$(globe) OpenAI 相容服務 (OpenAI / Ollama / LM Studio / DeepSeek)',
        description: `${status.hasOpenaiKey ? '已設定金鑰' : (status.isLocalOpenai ? '本機端點' : '尚未設定金鑰')}${status.provider === 'openai-compatible' ? ' · 目前使用中' : ''}`,
        detail: `目前端點：${status.baseUrl}`,
        value: 'openai-compatible',
      },
      {
        label: '$(flame) Google Gemini API',
        description: `${status.hasGeminiKey ? '已設定金鑰' : '尚未設定金鑰'}${status.provider === 'gemini' ? ' · 目前使用中' : ''}`,
        detail: '連線至 generativelanguage.googleapis.com（預設模型 gemini-2.5-flash）',
        value: 'gemini',
      },
    ],
    {
      title: '設定知識卡庫 AI 大模型提供者',
      placeHolder: '選擇用於檢索知識卡與回答問題的 AI 模型服務',
    },
  );

  if (!picked) return;

  /** @type {Parameters<typeof saveAiConfig>[1]} */
  const patch = { provider: picked.value };

  if (picked.value === 'openai-compatible') {
    const baseUrl = await vscode.window.showInputBox({
      title: 'OpenAI 相容 API Base URL',
      prompt: '例如 https://api.openai.com/v1 或本機 Ollama http://127.0.0.1:11434/v1',
      value: status.baseUrl,
      ignoreFocusOut: true,
    });
    if (baseUrl === undefined) return;
    patch.baseUrl = baseUrl.trim() || 'https://api.openai.com/v1';

    const model = await vscode.window.showInputBox({
      title: '模型名稱 (Model)',
      prompt: '例如 gpt-4o-mini、qwen2.5:7b、llama3.2、deepseek-chat（留空預設 gpt-4o-mini）',
      value: status.model,
      ignoreFocusOut: true,
    });
    if (model === undefined) return;
    patch.model = model.trim();

    const apiKey = await vscode.window.showInputBox({
      title: 'API Key（加密儲存於 VS Code SecretStorage）',
      prompt: isLocalEndpoint(patch.baseUrl)
        ? '本機服務（如 Ollama）可直接按 Enter 留空略過'
        : (status.hasOpenaiKey ? '留空保留既有金鑰；輸入 CLEAR 可清除金鑰' : '請輸入 API Key'),
      password: true,
      ignoreFocusOut: true,
    });
    if (apiKey === undefined) return;
    if (apiKey.trim().toUpperCase() === 'CLEAR') {
      patch.openaiApiKey = '__CLEAR__';
    } else if (apiKey.trim()) {
      patch.openaiApiKey = apiKey.trim();
    }
  } else if (picked.value === 'gemini') {
    const model = await vscode.window.showInputBox({
      title: 'Gemini 模型名稱',
      prompt: '例如 gemini-2.5-flash 或 gemini-2.5-pro（留空預設 gemini-2.5-flash）',
      value: status.model,
      ignoreFocusOut: true,
    });
    if (model === undefined) return;
    patch.model = model.trim();

    const apiKey = await vscode.window.showInputBox({
      title: 'Google Gemini API Key（加密儲存於 VS Code SecretStorage）',
      prompt: status.hasGeminiKey ? '留空保留既有金鑰；輸入 CLEAR 可清除金鑰' : '請輸入 Gemini API Key',
      password: true,
      ignoreFocusOut: true,
    });
    if (apiKey === undefined) return;
    if (apiKey.trim().toUpperCase() === 'CLEAR') {
      patch.geminiApiKey = '__CLEAR__';
    } else if (apiKey.trim()) {
      patch.geminiApiKey = apiKey.trim();
    }
  } else if (picked.value === 'vscode-lm') {
    patch.model = '';
  }

  await saveAiConfig(context, patch);
  vscode.window.showInformationMessage(`知識卡庫 AI 模型已更新為「${picked.label.replace(/\$\([^)]+\)\s*/, '')}」。`);
}

/**
 * 呼叫底層語言模型產生回覆文字
 * @param {vscode.ExtensionContext} context
 * @param {{ systemPrompt: string, userPrompt: string, cancellationToken?: vscode.CancellationToken }} req
 * @returns {Promise<{ text: string, providerLabel: string } | null>}
 */
async function invokeChatCompletion(context, req) {
  const status = await getAiStatus(context);

  /**
   * 1. VS Code Built-in Language Model (vscode.lm)
   */
  const tryVscodeLm = async () => {
    if (!vscode.lm || typeof vscode.lm.selectChatModels !== 'function') {
      return null;
    }
    let models = await vscode.lm.selectChatModels({});
    if (!models || models.length === 0) {
      return null;
    }
    let chosen = models[0];
    if (status.model) {
      const needle = status.model.toLowerCase();
      const matched = models.find(
        (m) =>
          (m.id && m.id.toLowerCase().includes(needle)) ||
          (m.name && m.name.toLowerCase().includes(needle)) ||
          (m.family && m.family.toLowerCase().includes(needle)),
      );
      if (matched) chosen = matched;
    }

    const combinedPrompt = `${req.systemPrompt}\n\n---\n\n${req.userPrompt}`;
    const messages = [vscode.LanguageModelChatMessage.User(combinedPrompt)];
    const token = req.cancellationToken ?? new vscode.CancellationTokenSource().token;
    const response = await chosen.sendRequest(messages, {}, token);
    let out = '';
    for await (const chunk of response.text) {
      out += chunk;
    }
    return {
      text: out.trim(),
      providerLabel: `VS Code LM (${chosen.name || chosen.id || chosen.family})`,
    };
  };

  /**
   * 2. OpenAI Compatible API (OpenAI / Ollama / LM Studio / DeepSeek)
   */
  const tryOpenAiCompatible = async () => {
    const canCall = Boolean(status.openaiKey) || status.isLocalOpenai;
    if (!canCall) return null;

    const endpoint = `${status.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const modelName = status.model || 'gpt-4o-mini';
    /** @type {Record<string, string>} */
    const headers = {
      'Content-Type': 'application/json',
    };
    if (status.openaiKey) {
      headers.Authorization = `Bearer ${status.openaiKey}`;
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelName,
        temperature: 0.2,
        messages: [
          { role: 'system', content: req.systemPrompt },
          { role: 'user', content: req.userPrompt },
        ],
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`OpenAI 相容 API 回應錯誤 (${res.status})：${errBody.slice(0, 240) || res.statusText}`);
    }

    const data = /** @type {any} */ (await res.json());
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string') {
      throw new Error('OpenAI 相容 API 未回傳有效的 message.content。');
    }

    const hostLabel = status.isLocalOpenai ? '本機模型' : 'OpenAI 相容';
    return {
      text: text.trim(),
      providerLabel: `${hostLabel} (${modelName})`,
    };
  };

  /**
   * 3. Google Gemini REST API
   */
  const tryGemini = async () => {
    if (!status.geminiKey) return null;

    const modelName = status.model || 'gemini-2.5-flash';
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': status.geminiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: req.systemPrompt }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: req.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: 0.2,
        },
      }),
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Gemini API 回應錯誤 (${res.status})：${errBody.slice(0, 240) || res.statusText}`);
    }

    const data = /** @type {any} */ (await res.json());
    const parts = data?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts)
      ? parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('')
      : '';
    if (!text) {
      throw new Error('Gemini API 未回傳有效的文字內容。');
    }

    return {
      text: text.trim(),
      providerLabel: `Google Gemini (${modelName})`,
    };
  };

  if (status.provider === 'vscode-lm') {
    const res = await tryVscodeLm();
    if (!res) {
      throw new Error('找不到可用的 VS Code 內建語言模型 (vscode.lm)。請確認已啟用 Copilot，或改為設定 OpenAI / Ollama / Gemini API。');
    }
    return res;
  }

  if (status.provider === 'openai-compatible') {
    const res = await tryOpenAiCompatible();
    if (!res) {
      throw new Error('尚未設定 OpenAI 相容服務的 API Key（或本機 Ollama URL）。請點擊「AI 模型設定」進行配置。');
    }
    return res;
  }

  if (status.provider === 'gemini') {
    const res = await tryGemini();
    if (!res) {
      throw new Error('尚未設定 Google Gemini API Key。請點擊「AI 模型設定」進行配置。');
    }
    return res;
  }

  // auto 模式：依序嘗試已設定金鑰之服務 -> 本機端點 -> VS Code 內建模型
  /** @type {Array<() => Promise<{ text: string, providerLabel: string } | null>>} */
  const pipeline = [];
  if (status.hasOpenaiKey || (status.isLocalOpenai && status.baseUrl !== 'https://api.openai.com/v1')) {
    pipeline.push(tryOpenAiCompatible);
  }
  if (status.hasGeminiKey) {
    pipeline.push(tryGemini);
  }
  pipeline.push(tryVscodeLm);
  if (status.isLocalOpenai && !pipeline.includes(tryOpenAiCompatible)) {
    pipeline.push(tryOpenAiCompatible);
  }

  /** @type {Error | null} */
  let lastError = null;
  for (const runner of pipeline) {
    try {
      const out = await runner();
      if (out) return out;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  if (lastError) {
    throw lastError;
  }
  return null;
}

/**
 * @param {IndexedCardEntry} entry
 * @param {string} matchedBy
 * @returns {RetrievedCardView}
 */
function toRetrievedCardView(entry, matchedBy) {
  const cleanSnippet = entry.card.content.replace(/\s+/g, ' ').trim();
  return {
    id: entry.card.id,
    title: entry.card.title,
    deckName: entry.deckName,
    deckUri: entry.deckUri,
    deckPath: entry.deckPath,
    tags: entry.card.tags,
    source: entry.card.source,
    createdAt: entry.card.createdAt,
    updatedAt: entry.card.updatedAt,
    snippet: cleanSnippet.length > 160 ? `${cleanSnippet.slice(0, 160)}…` : cleanSnippet,
    matchedBy,
  };
}

/**
 * 兩階段 AI 知識卡檢索與問答：
 * 1. 先透過中英程式碼混合 BM25 預篩選候選知識卡，並交由 AI 大模型進行語意檢索挑出最相關知識卡
 * 2. 將獲選知識卡的完整內容、建立／修改時間、標籤與來源組裝為依據，由 AI 大模型回答使用者問題
 *
 * @param {vscode.ExtensionContext} context
 * @param {{
 *   question: string,
 *   entries: IndexedCardEntry[],
 *   history?: Array<{ role: 'user' | 'assistant', content: string }>,
 *   onProgress?: (status: { stage: string, message: string }) => void,
 *   cancellationToken?: vscode.CancellationToken
 * }} params
 * @returns {Promise<AiQaResponse>}
 */
async function askWithKnowledgeCards(context, params) {
  const question = (params.question || '').trim();
  const entries = params.entries || [];
  const status = await getAiStatus(context);
  const maxK = status.maxRetrievedCards || 6;

  if (entries.length === 0) {
    return {
      aiAvailable: true,
      answer: '目前檢索範圍內尚無任何知識卡。請先新增知識卡紀錄學習筆記後，再向 AI 提問！',
      providerLabel: '知識卡檢索引擎',
      retrievalReason: '範圍內知識卡數量為 0',
      retrievedCards: [],
      totalScannedCards: 0,
    };
  }

  params.onProgress?.({
    stage: 'indexing',
    message: `正在掃描 ${entries.length} 張知識卡進行混合關鍵字預檢索…`,
  });

  // 第一步：本地中英／程式碼 BM25 檢索候選池
  const bm25Ranked = rankKnowledgeCards(question, entries, { limit: 24, minScore: 0 });
  const positiveBm25 = bm25Ranked.filter((r) => r.score > 0);

  // 構建送給 AI 語意檢索器的候選集（最多 28 張，涵蓋 BM25 命中與最新／置頂卡片，避免同義詞漏檢）
  /** @type {IndexedCardEntry[]} */
  const candidatePool = [];
  /** @type {Set<string>} */
  const seenKeys = new Set();

  const pushCandidate = (/** @type {IndexedCardEntry} */ entry) => {
    const key = `${entry.deckUri}::${entry.card.id}`;
    if (!seenKeys.has(key) && candidatePool.length < 28) {
      seenKeys.add(key);
      candidatePool.push(entry);
    }
  };

  for (const r of positiveBm25) {
    pushCandidate(r.entry);
  }
  const recentSorted = [...entries].sort((a, b) => {
    if (a.card.pinned !== b.card.pinned) return a.card.pinned ? -1 : 1;
    return Date.parse(b.card.updatedAt) - Date.parse(a.card.updatedAt);
  });
  for (const e of recentSorted) {
    pushCandidate(e);
  }

  const bm25TopSet = new Set(
    positiveBm25.slice(0, maxK).map((r) => `${r.entry.deckUri}::${r.entry.card.id}`),
  );

  // 第二步：呼叫 AI 大模型進行語意檢索（若已啟用且有多張候選卡）
  /** @type {IndexedCardEntry[]} */
  let selectedEntries = [];
  /** @type {Map<string, string>} */
  const matchSourceMap = new Map();
  let retrievalReason = '';
  let activeProviderLabel = '';

  if (status.useLlmRetrieval && candidatePool.length > 1) {
    params.onProgress?.({
      stage: 'llm-retrieving',
      message: `正在透過 AI 大模型從 ${candidatePool.length} 張候選卡片進行語意檢索…`,
    });

    const { catalogText, refMap } = buildCompactCatalogForLlm(candidatePool, 220);
    const validRefIds = new Set(refMap.keys());

    const retrievalSystemPrompt = [
      '你是一位精準的「學習知識卡檢索代理 (Knowledge Card Retriever)」。',
      '你的任務是閱讀使用者的問題與知識卡目錄，挑選出與回答該問題直接相關或語意相關的知識卡代號（例如 C1, C3）。',
      `最多挑選 ${maxK} 張最相關的卡片；若沒有任何卡片相關，selectedIds 請回傳空陣列 []。`,
      '請只輸出純 JSON 物件，不要加上其他多餘文字，格式如下：',
      '{"selectedIds": ["C1", "C2"], "reason": "簡短說明為何挑選這些知識卡（30字內）"}',
    ].join('\n');

    const retrievalUserPrompt = [
      `【使用者問題】\n${question}`,
      '',
      `【候選知識卡目錄（共 ${candidatePool.length} 張）】\n${catalogText}`,
    ].join('\n');

    const llmPickResponse = await invokeChatCompletion(context, {
      systemPrompt: retrievalSystemPrompt,
      userPrompt: retrievalUserPrompt,
      cancellationToken: params.cancellationToken,
    });

    if (!llmPickResponse) {
      // 尚未設定任何可用的 AI 模型：回傳本地 BM25 檢索結果並提示設定 AI
      const fallbackEntries = positiveBm25.slice(0, maxK).map((r) => r.entry);
      return {
        aiAvailable: false,
        answer: [
          '目前已為您透過本地混合檢索引擎找到最相關的知識卡（如上方卡片清單所示）。',
          '',
          '尚未偵測到可用的 **AI 大模型** 來為您綜合整理回答。您可以點擊右上角 **「⚙ AI 模型設定」** 選擇以下任一方式啟用 AI 問答：',
          '- **VS Code 內建語言模型 (`vscode.lm`)**：若已登入 GitHub Copilot 可直接使用，免填 API Key。',
          '- **OpenAI 相容服務**：支援 OpenAI、DeepSeek、OpenRouter，或本機免費的 **Ollama**（`http://127.0.0.1:11434/v1`）。',
          '- **Google Gemini API**：填入 Gemini API Key 即可使用 `gemini-2.5-flash`。',
        ].join('\n'),
        providerLabel: '尚未設定 AI 模型（僅顯示本地檢索結果）',
        retrievalReason: positiveBm25.length > 0
          ? `依關鍵字相關度檢索出 ${fallbackEntries.length} 張知識卡`
          : '未找到字面完全吻合的知識卡，請設定 AI 模型以啟用語意檢索',
        retrievedCards: fallbackEntries.map((e) => toRetrievedCardView(e, 'bm25')),
        totalScannedCards: entries.length,
      };
    }

    activeProviderLabel = llmPickResponse.providerLabel;
    const parsedPick = parseLlmSelectedIds(llmPickResponse.text, validRefIds);
    retrievalReason = parsedPick.reason;

    if (parsedPick.parsedOk) {
      for (const refId of parsedPick.selectedRefIds.slice(0, maxK)) {
        const entry = refMap.get(refId);
        if (entry) {
          const key = `${entry.deckUri}::${entry.card.id}`;
          selectedEntries.push(entry);
          matchSourceMap.set(key, bm25TopSet.has(key) ? 'AI 語意 + 關鍵字' : 'AI 語意檢索');
        }
      }
    } else {
      // 若模型未依 JSON 格式輸出，退回使用 BM25 前幾名
      for (const r of positiveBm25.slice(0, maxK)) {
        const key = `${r.entry.deckUri}::${r.entry.card.id}`;
        selectedEntries.push(r.entry);
        matchSourceMap.set(key, '關鍵字檢索');
      }
    }
  } else {
    // 單張卡片或停用兩階段檢索時，直接取 BM25 命中或唯一卡片
    const baseList = candidatePool.length === 1
      ? candidatePool
      : (positiveBm25.length > 0 ? positiveBm25.slice(0, maxK).map((r) => r.entry) : candidatePool.slice(0, Math.min(3, maxK)));
    for (const entry of baseList) {
      const key = `${entry.deckUri}::${entry.card.id}`;
      selectedEntries.push(entry);
      matchSourceMap.set(key, positiveBm25.length > 0 ? '關鍵字檢索' : '近期知識卡');
    }
  }

  // 若 AI 語意檢索回傳 0 張但 BM25 有高分命中，補充最高分的 2 張供回答階段最終確認
  if (selectedEntries.length === 0 && positiveBm25.length > 0) {
    for (const r of positiveBm25.slice(0, Math.min(2, maxK))) {
      const key = `${r.entry.deckUri}::${r.entry.card.id}`;
      selectedEntries.push(r.entry);
      matchSourceMap.set(key, '關鍵字候選');
    }
  }

  const retrievedCards = selectedEntries.map((entry) => {
    const key = `${entry.deckUri}::${entry.card.id}`;
    return toRetrievedCardView(entry, matchSourceMap.get(key) || 'AI 檢索');
  });

  params.onProgress?.({
    stage: 'answering',
    message: selectedEntries.length > 0
      ? `已檢索到 ${selectedEntries.length} 張相關知識卡，正在根據卡片內容生成回答…`
      : '未檢索到直接相關的知識卡，正在請 AI 說明並提供學習建議…',
  });

  // 第三步：將檢索出的完整知識卡內容提供給 AI 大模型生成有憑有據的回答
  const cardsContextText = selectedEntries.length > 0
    ? selectedEntries
        .map((item, idx) => {
          const c = item.card;
          const metaLines = [
            `### [知識卡 #${idx + 1}] ${c.title}`,
            `- 所屬知識卡庫：${item.deckName} (${item.deckPath})`,
            `- 建立時間：${c.createdAt}`,
            `- 上次修改時間：${c.updatedAt}`,
          ];
          if (c.tags.length > 0) metaLines.push(`- 標籤：${c.tags.join(', ')}`);
          if (c.source) metaLines.push(`- 筆記來源：${c.source}`);
          metaLines.push('', '【知識卡內文】', c.content || '（無內文）');
          return metaLines.join('\n');
        })
        .join('\n\n---\n\n')
    : '（目前知識卡庫中沒有檢索到與此問題直接相關的知識卡）';

  const historyBlock = Array.isArray(params.history) && params.history.length > 0
    ? params.history
        .slice(-4)
        .map((m) => `${m.role === 'user' ? '使用者' : 'AI 助教'}：${m.content.slice(0, 400)}`)
        .join('\n')
    : '';

  const answerSystemPrompt = [
    '你是一位專業、親切的「個人知識卡庫 AI 學習助教」。',
    '請嚴格遵循以下原則回答使用者的問題：',
    '1. **以知識卡內容為核心依據**：優先且忠實地根據下方提供的【檢索到的知識卡】內文來回答問題。',
    '2. **明確標註引用來源**：引用知識卡觀點、指令或程式碼時，請在段落中標明知識卡標題，例如：`根據知識卡《標題》…`。',
    '3. **誠實揭露知識邊界**：若檢索到的知識卡未涵蓋使用者的問題（或僅涵蓋部分），請先明確告知「目前的知識卡庫尚未記錄這部分的筆記（或僅記錄了…）」，接著可以簡短提供補充說明並建議使用者可將該重點新增為知識卡。',
    '4. **排版清晰易讀**：善用條列重點、粗體關鍵字與程式碼區塊，預設使用繁體中文回答。',
  ].join('\n');

  const answerUserPrompt = [
    historyBlock ? `【近期對話脈絡】\n${historyBlock}\n` : '',
    `【檢索到的知識卡（共 ${selectedEntries.length} 張，掃描總數 ${entries.length} 張）】\n${cardsContextText}`,
    '',
    `【使用者問題】\n${question}`,
  ]
    .filter(Boolean)
    .join('\n');

  const answerRes = await invokeChatCompletion(context, {
    systemPrompt: answerSystemPrompt,
    userPrompt: answerUserPrompt,
    cancellationToken: params.cancellationToken,
  });

  if (!answerRes) {
    return {
      aiAvailable: false,
      answer: [
        '目前已為您透過本地檢索引擎找到相關知識卡。',
        '請點擊右上角 **「⚙ AI 模型設定」** 配置 VS Code 內建模型、OpenAI 相容服務（如 Ollama）或 Google Gemini API 以啟用 AI 自動回答！',
      ].join('\n'),
      providerLabel: '尚未設定 AI 模型',
      retrievalReason: `已檢索 ${retrievedCards.length} 張相關知識卡`,
      retrievedCards,
      totalScannedCards: entries.length,
    };
  }

  return {
    aiAvailable: true,
    answer: answerRes.text,
    providerLabel: answerRes.providerLabel || activeProviderLabel,
    retrievalReason: retrievalReason || `自 ${entries.length} 張知識卡中檢索出 ${retrievedCards.length} 張相關筆記`,
    retrievedCards,
    totalScannedCards: entries.length,
  };
}

module.exports = {
  SECRET_OPENAI_KEY,
  SECRET_GEMINI_KEY,
  isLocalEndpoint,
  getAiStatus,
  saveAiConfig,
  configureAiInteractive,
  askWithKnowledgeCards,
};
