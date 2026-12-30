// @ts-check
'use strict';

(function initKnowledgeCardsWebview() {
  // @ts-ignore
  const vscode = acquireVsCodeApi();
  // @ts-ignore
  const renderMarkdownToDom = window.renderMarkdownToDom;

  /**
   * @typedef {object} CardItem
   * @property {string} id
   * @property {string} title
   * @property {string} content
   * @property {string[]} tags
   * @property {string} source
   * @property {boolean} pinned
   * @property {string} createdAt
   * @property {string} updatedAt
   */

  const state = {
    /** @type {'deck' | 'standalone-qa'} */
    viewKind: document.body.dataset.viewKind === 'standalone-qa' ? 'standalone-qa' : 'deck',
    /** @type {'studio' | 'qa'} */
    activeTab: document.body.dataset.viewKind === 'standalone-qa' ? 'qa' : 'studio',
    /** @type {'edit' | 'preview' | 'split'} */
    editorLayout: 'split',
    deckUri: '',
    relativePath: '',
    /** @type {{ id: string, name: string, description: string, createdAt: string, updatedAt: string }} */
    library: { id: '', name: '知識卡庫', description: '', createdAt: '', updatedAt: '' },
    /** @type {CardItem[]} */
    cards: [],
    /** @type {string | null} */
    parseError: null,
    /** @type {string | null} */
    selectedCardId: null,
    isDirty: false,
    searchQuery: '',
    selectedTag: '',
    sortBy: 'updated',
    /** @type {Array<{ uri: string, name: string, relativePath: string, cardCount: number }>} */
    workspaceDecks: [],
    aiStatus: {
      provider: 'auto',
      baseUrl: 'https://api.openai.com/v1',
      model: '',
      maxRetrievedCards: 6,
      useLlmRetrieval: true,
      hasOpenaiKey: false,
      hasGeminiKey: false,
      vscodeModelCount: 0,
    },
    qaBusy: false,
    /** @type {Array<{ role: 'user' | 'assistant', content: string }>} */
    qaHistory: [],
  };

  // --- DOM Elements ---
  const el = {
    headerTitle: /** @type {HTMLElement} */ (document.getElementById('header-title')),
    headerExtBadge: /** @type {HTMLElement} */ (document.getElementById('header-ext-badge')),
    headerSubtitle: /** @type {HTMLElement} */ (document.getElementById('header-subtitle')),
    modeTabsWrap: /** @type {HTMLElement} */ (document.getElementById('mode-tabs-wrap')),
    tabStudioBtn: /** @type {HTMLButtonElement} */ (document.getElementById('tab-studio-btn')),
    tabQaBtn: /** @type {HTMLButtonElement} */ (document.getElementById('tab-qa-btn')),
    deckHeaderActions: /** @type {HTMLElement} */ (document.getElementById('deck-header-actions')),
    btnNewCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-new-card')),
    btnEditDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-edit-deck')),
    btnMoveDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-move-deck')),
    btnDeleteDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-delete-deck')),
    btnOpenJson: /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-json')),

    errorBanner: /** @type {HTMLElement} */ (document.getElementById('error-banner')),
    errorBannerText: /** @type {HTMLElement} */ (document.getElementById('error-banner-text')),
    btnFixJson: /** @type {HTMLButtonElement} */ (document.getElementById('btn-fix-json')),

    studioView: /** @type {HTMLElement} */ (document.getElementById('studio-view')),
    qaView: /** @type {HTMLElement} */ (document.getElementById('qa-view')),

    searchInput: /** @type {HTMLInputElement} */ (document.getElementById('card-search-input')),
    tagFilterSelect: /** @type {HTMLSelectElement} */ (document.getElementById('tag-filter-select')),
    sortSelect: /** @type {HTMLSelectElement} */ (document.getElementById('sort-select')),
    cardList: /** @type {HTMLUListElement} */ (document.getElementById('card-list')),

    emptyCardState: /** @type {HTMLElement} */ (document.getElementById('empty-card-state')),
    btnEmptyAddCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-empty-add-card')),
    cardDetailWrap: /** @type {HTMLElement} */ (document.getElementById('card-detail-wrap')),
    createdAtText: /** @type {HTMLElement} */ (document.getElementById('card-created-at')),
    updatedAtText: /** @type {HTMLElement} */ (document.getElementById('card-updated-at')),
    dirtyBadge: /** @type {HTMLElement} */ (document.getElementById('dirty-badge')),

    cardForm: /** @type {HTMLFormElement} */ (document.getElementById('card-edit-form')),
    inputTitle: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-title')),
    inputTags: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-tags')),
    inputSource: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-source')),
    inputPinned: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-pinned')),
    inputContent: /** @type {HTMLTextAreaElement} */ (document.getElementById('edit-card-content')),
    markdownPreview: /** @type {HTMLElement} */ (document.getElementById('card-markdown-preview')),
    contentWorkspace: /** @type {HTMLElement} */ (document.getElementById('content-workspace')),
    layoutEditBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-edit-btn')),
    layoutSplitBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-split-btn')),
    layoutPreviewBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-preview-btn')),
    btnSaveCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-save-card')),
    btnMoveCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-move-card')),
    btnDeleteCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-delete-card')),

    // AI Q&A Elements
    qaScopeSelect: /** @type {HTMLSelectElement} */ (document.getElementById('qa-scope-select')),
    qaProviderPill: /** @type {HTMLElement} */ (document.getElementById('qa-provider-pill')),
    btnClearQa: /** @type {HTMLButtonElement} */ (document.getElementById('btn-clear-qa')),
    btnOpenAiSettings: /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-ai-settings')),
    qaMessages: /** @type {HTMLElement} */ (document.getElementById('qa-messages')),
    qaWelcome: /** @type {HTMLElement} */ (document.getElementById('qa-welcome')),
    qaForm: /** @type {HTMLFormElement} */ (document.getElementById('qa-form')),
    qaInput: /** @type {HTMLTextAreaElement} */ (document.getElementById('qa-input')),
    btnSendQa: /** @type {HTMLButtonElement} */ (document.getElementById('btn-send-qa')),

    // Dialogs
    addCardDialog: /** @type {HTMLDialogElement} */ (document.getElementById('add-card-dialog')),
    addCardForm: /** @type {HTMLFormElement} */ (document.getElementById('add-card-form')),
    newCardTitle: /** @type {HTMLInputElement} */ (document.getElementById('new-card-title')),
    newCardTags: /** @type {HTMLInputElement} */ (document.getElementById('new-card-tags')),
    newCardSource: /** @type {HTMLInputElement} */ (document.getElementById('new-card-source')),
    newCardPinned: /** @type {HTMLInputElement} */ (document.getElementById('new-card-pinned')),
    newCardContent: /** @type {HTMLTextAreaElement} */ (document.getElementById('new-card-content')),

    editDeckDialog: /** @type {HTMLDialogElement} */ (document.getElementById('edit-deck-dialog')),
    editDeckForm: /** @type {HTMLFormElement} */ (document.getElementById('edit-deck-form')),
    deckNameInput: /** @type {HTMLInputElement} */ (document.getElementById('deck-name-input')),
    deckDescInput: /** @type {HTMLTextAreaElement} */ (document.getElementById('deck-desc-input')),

    moveCardDialog: /** @type {HTMLDialogElement} */ (document.getElementById('move-card-dialog')),
    moveCardForm: /** @type {HTMLFormElement} */ (document.getElementById('move-card-form')),
    moveTargetSelect: /** @type {HTMLSelectElement} */ (document.getElementById('move-target-select')),
    newTargetDeckGroup: /** @type {HTMLElement} */ (document.getElementById('new-target-deck-group')),
    newTargetDeckName: /** @type {HTMLInputElement} */ (document.getElementById('new-target-deck-name')),

    confirmDeleteDialog: /** @type {HTMLDialogElement} */ (document.getElementById('confirm-delete-dialog')),
    confirmDeleteTitle: /** @type {HTMLElement} */ (document.getElementById('confirm-delete-title')),
    confirmDeleteDesc: /** @type {HTMLElement} */ (document.getElementById('confirm-delete-desc')),

    aiSettingsDialog: /** @type {HTMLDialogElement} */ (document.getElementById('ai-settings-dialog')),
    aiSettingsForm: /** @type {HTMLFormElement} */ (document.getElementById('ai-settings-form')),
    aiProviderSelect: /** @type {HTMLSelectElement} */ (document.getElementById('ai-provider-select')),
    aiBaseUrlInput: /** @type {HTMLInputElement} */ (document.getElementById('ai-baseurl-input')),
    aiModelInput: /** @type {HTMLInputElement} */ (document.getElementById('ai-model-input')),
    aiMaxCardsInput: /** @type {HTMLInputElement} */ (document.getElementById('ai-max-cards-input')),
    aiUseLlmCheck: /** @type {HTMLInputElement} */ (document.getElementById('ai-use-llm-check')),
    aiOpenaiKeyInput: /** @type {HTMLInputElement} */ (document.getElementById('ai-openai-key-input')),
    aiGeminiKeyInput: /** @type {HTMLInputElement} */ (document.getElementById('ai-gemini-key-input')),
    aiKeyStatusHint: /** @type {HTMLElement} */ (document.getElementById('ai-key-status-hint')),

    toastStatus: /** @type {HTMLElement} */ (document.getElementById('toast-status')),
  };

  /** @type {{ kind: 'card' | 'deck', cardId?: string } | null} */
  let pendingDeleteTarget = null;
  /** @type {NodeJS.Timeout | number | undefined} */
  let toastTimer;
  /** @type {HTMLElement | null} */
  let activeProgressMsgEl = null;

  /**
   * @param {string} iso
   * @returns {string}
   */
  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleString('zh-TW', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  }

  /**
   * @param {string} iso
   * @returns {string}
   */
  function formatShortDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const diffSec = Math.round((Date.now() - d.getTime()) / 1000);
    if (diffSec >= 0 && diffSec < 60) return '剛剛';
    if (diffSec >= 60 && diffSec < 3600) return `${Math.floor(diffSec / 60)} 分鐘前`;
    if (diffSec >= 3600 && diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小時前`;
    return d.toLocaleDateString('zh-TW', { month: '2-digit', day: '2-digit' });
  }

  /**
   * @param {string} message
   */
  function showToast(message) {
    clearTimeout(toastTimer);
    el.toastStatus.textContent = message;
    el.toastStatus.hidden = false;
    toastTimer = window.setTimeout(() => {
      el.toastStatus.hidden = true;
    }, 2400);
  }

  /**
   * @returns {CardItem | undefined}
   */
  function getSelectedCard() {
    return state.cards.find((c) => c.id === state.selectedCardId);
  }

  /**
   * @param {boolean} dirty
   */
  function setDirty(dirty) {
    state.isDirty = dirty;
    el.dirtyBadge.hidden = !dirty;
  }

  /**
   * 切換上方「知識卡管理」與「AI 知識卡問答」模式
   * @param {'studio' | 'qa'} tab
   */
  function setActiveTab(tab) {
    if (state.viewKind === 'standalone-qa') {
      tab = 'qa';
    }
    state.activeTab = tab;
    const isStudio = tab === 'studio';
    el.studioView.hidden = !isStudio;
    el.qaView.hidden = isStudio;
    el.tabStudioBtn.setAttribute('aria-pressed', String(isStudio));
    el.tabQaBtn.setAttribute('aria-pressed', String(!isStudio));
    if (!isStudio) {
      el.qaInput.focus();
    }
  }

  /**
   * 切換內文編輯器顯示模式：編輯／並排／預覽
   * @param {'edit' | 'preview' | 'split'} layout
   */
  function setEditorLayout(layout) {
    state.editorLayout = layout;
    el.contentWorkspace.dataset.layout = layout;
    el.inputContent.hidden = layout === 'preview';
    el.markdownPreview.hidden = layout === 'edit';
    el.layoutEditBtn.setAttribute('aria-pressed', String(layout === 'edit'));
    el.layoutSplitBtn.setAttribute('aria-pressed', String(layout === 'split'));
    el.layoutPreviewBtn.setAttribute('aria-pressed', String(layout === 'preview'));
    if (layout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, el.inputContent.value);
    }
  }

  function renderHeader() {
    if (state.viewKind === 'standalone-qa') {
      el.headerTitle.textContent = 'AI 知識卡檢索與問答中心';
      el.headerExtBadge.textContent = 'RAG 檢索問答';
      const totalCards = state.workspaceDecks.reduce((acc, d) => acc + d.cardCount, 0);
      el.headerSubtitle.textContent = `工作區共 ${state.workspaceDecks.length} 個知識卡庫 (.kcards) · 總計 ${totalCards} 張知識卡`;
      el.modeTabsWrap.hidden = true;
      el.deckHeaderActions.hidden = true;
      return;
    }

    el.headerTitle.textContent = state.library.name || '知識卡庫';
    el.headerExtBadge.textContent = '.kcards';
    el.headerSubtitle.replaceChildren();

    const parts = [
      `${state.cards.length} 張知識卡`,
      state.relativePath ? `路徑：${state.relativePath}` : '',
      state.library.description ? `說明：${state.library.description}` : '',
      state.library.updatedAt ? `卡庫更新：${formatDateTime(state.library.updatedAt)}` : '',
    ].filter(Boolean);

    parts.forEach((p) => {
      const span = document.createElement('span');
      span.textContent = p;
      el.headerSubtitle.appendChild(span);
    });

    el.errorBanner.hidden = !state.parseError;
    if (state.parseError) {
      el.errorBannerText.textContent = state.parseError;
    }
  }

  function renderTagFilterOptions() {
    /** @type {Set<string>} */
    const tagsSet = new Set();
    state.cards.forEach((c) => c.tags.forEach((t) => tagsSet.add(t)));
    const sortedTags = Array.from(tagsSet).sort((a, b) => a.localeCompare(b, 'zh-Hant'));

    const prev = state.selectedTag;
    el.tagFilterSelect.replaceChildren();

    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = '所有標籤';
    el.tagFilterSelect.appendChild(allOpt);

    for (const tag of sortedTags) {
      const opt = document.createElement('option');
      opt.value = tag;
      opt.textContent = `#${tag}`;
      el.tagFilterSelect.appendChild(opt);
    }

    if (prev && tagsSet.has(prev)) {
      el.tagFilterSelect.value = prev;
    } else {
      state.selectedTag = '';
      el.tagFilterSelect.value = '';
    }
  }

  /**
   * @returns {CardItem[]}
   */
  function getFilteredSortedCards() {
    const q = state.searchQuery.trim().toLowerCase();
    const tag = state.selectedTag;

    const filtered = state.cards.filter((card) => {
      if (tag && !card.tags.includes(tag)) return false;
      if (!q) return true;
      return (
        card.title.toLowerCase().includes(q) ||
        card.content.toLowerCase().includes(q) ||
        card.source.toLowerCase().includes(q) ||
        card.tags.some((t) => t.toLowerCase().includes(q))
      );
    });

    return filtered.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (state.sortBy === 'created') {
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      }
      if (state.sortBy === 'title') {
        return a.title.localeCompare(b.title, 'zh-Hant');
      }
      return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
    });
  }

  function renderCardList() {
    const visibleCards = getFilteredSortedCards();
    el.cardList.replaceChildren();

    if (visibleCards.length === 0) {
      const li = document.createElement('li');
      li.className = 'hint-text';
      li.textContent = state.cards.length === 0
        ? '此卡庫目前沒有知識卡，點擊上方「＋新增知識卡」開始記錄學習筆記！'
        : '找不到符合篩選條件的知識卡。';
      el.cardList.appendChild(li);
      return;
    }

    for (const card of visibleCards) {
      const li = document.createElement('li');
      li.className = 'card-list-item';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'card-select-btn';
      btn.setAttribute('aria-current', String(card.id === state.selectedCardId));
      btn.addEventListener('click', () => {
        if (state.isDirty) {
          saveCurrentCardEdits();
        }
        selectCard(card.id);
      });

      const titleRow = document.createElement('div');
      titleRow.className = 'card-item-title';
      const titleSpan = document.createElement('span');
      titleSpan.textContent = card.title || '未命名知識卡';
      titleRow.appendChild(titleSpan);

      if (card.pinned) {
        const star = document.createElement('span');
        star.className = 'pin-mark';
        star.setAttribute('aria-label', '置頂重點');
        star.textContent = '★';
        titleRow.appendChild(star);
      }
      btn.appendChild(titleRow);

      if (card.content.trim()) {
        const snippet = document.createElement('div');
        snippet.className = 'card-item-snippet';
        snippet.textContent = card.content.replace(/\s+/g, ' ').trim().slice(0, 100);
        btn.appendChild(snippet);
      }

      const footer = document.createElement('div');
      footer.className = 'card-item-footer';

      const tagWrap = document.createElement('div');
      tagWrap.className = 'tag-list';
      card.tags.slice(0, 3).forEach((t) => {
        const chip = document.createElement('span');
        chip.className = 'tag-chip';
        chip.textContent = `#${t}`;
        tagWrap.appendChild(chip);
      });
      footer.appendChild(tagWrap);

      const timeSpan = document.createElement('span');
      timeSpan.textContent = `修改：${formatShortDate(card.updatedAt)}`;
      footer.appendChild(timeSpan);

      btn.appendChild(footer);
      li.appendChild(btn);
      el.cardList.appendChild(li);
    }
  }

  /**
   * @param {string | null} cardId
   * @param {{ preserveDirtyIfSame?: boolean }} [opts]
   */
  function selectCard(cardId, opts = {}) {
    if (opts.preserveDirtyIfSame && state.isDirty && cardId === state.selectedCardId) {
      const latest = state.cards.find((c) => c.id === cardId);
      if (latest) {
        el.createdAtText.textContent = `建立時間：${formatDateTime(latest.createdAt)}`;
        el.updatedAtText.textContent = `上次修改：${formatDateTime(latest.updatedAt)}`;
      }
      renderCardList();
      return;
    }

    state.selectedCardId = cardId;
    const card = getSelectedCard();
    renderCardList();

    if (!card) {
      el.emptyCardState.hidden = false;
      el.cardDetailWrap.hidden = true;
      setDirty(false);
      return;
    }

    el.emptyCardState.hidden = true;
    el.cardDetailWrap.hidden = false;

    el.createdAtText.textContent = `建立時間：${formatDateTime(card.createdAt)}`;
    el.updatedAtText.textContent = `上次修改：${formatDateTime(card.updatedAt)}`;
    el.inputTitle.value = card.title;
    el.inputTags.value = card.tags.join(', ');
    el.inputSource.value = card.source || '';
    el.inputPinned.checked = Boolean(card.pinned);
    el.inputContent.value = card.content;
    setDirty(false);

    if (state.editorLayout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, card.content);
    }
  }

  function saveCurrentCardEdits() {
    const card = getSelectedCard();
    if (!card) return;
    const title = el.inputTitle.value.trim();
    if (!title) {
      el.inputTitle.setCustomValidity('請輸入知識卡標題');
      el.inputTitle.reportValidity();
      el.inputTitle.focus();
      return;
    }
    el.inputTitle.setCustomValidity('');

    vscode.postMessage({
      type: 'updateCard',
      cardId: card.id,
      patch: {
        title,
        tags: el.inputTags.value,
        source: el.inputSource.value.trim(),
        pinned: el.inputPinned.checked,
        content: el.inputContent.value,
      },
    });
    setDirty(false);
  }

  function renderQaScopeOptions() {
    const prevValue = el.qaScopeSelect.value;
    el.qaScopeSelect.replaceChildren();

    if (state.viewKind === 'deck' && state.deckUri) {
      const currentOpt = document.createElement('option');
      currentOpt.value = state.deckUri;
      currentOpt.textContent = `目前卡庫：${state.library.name} (${state.cards.length} 張卡)`;
      el.qaScopeSelect.appendChild(currentOpt);
    }

    const totalCards = state.workspaceDecks.reduce((sum, d) => sum + d.cardCount, 0);
    const allOpt = document.createElement('option');
    allOpt.value = '__ALL__';
    allOpt.textContent = `工作區全部知識卡庫 (${state.workspaceDecks.length} 個卡庫 / ${totalCards} 張卡)`;
    el.qaScopeSelect.appendChild(allOpt);

    for (const d of state.workspaceDecks) {
      if (state.viewKind === 'deck' && d.uri === state.deckUri) continue;
      const opt = document.createElement('option');
      opt.value = d.uri;
      opt.textContent = `${d.name} (${d.cardCount} 張卡 · ${d.relativePath})`;
      el.qaScopeSelect.appendChild(opt);
    }

    const hasPrev = Array.from(el.qaScopeSelect.options).some((o) => o.value === prevValue);
    if (hasPrev) {
      el.qaScopeSelect.value = prevValue;
    } else if (state.viewKind === 'deck' && state.deckUri) {
      el.qaScopeSelect.value = state.deckUri;
    } else {
      el.qaScopeSelect.value = '__ALL__';
    }
  }

  function renderAiStatusSummary() {
    const s = state.aiStatus;
    const labelMap = {
      auto: '自動偵測',
      'vscode-lm': `VS Code 內建模型 (${s.vscodeModelCount})`,
      'openai-compatible': `OpenAI 相容${s.model ? ` (${s.model})` : ''}`,
      gemini: `Google Gemini${s.model ? ` (${s.model})` : ''}`,
    };
    const keyInfo = [];
    if (s.hasOpenaiKey) keyInfo.push('OpenAI Key ✓');
    if (s.hasGeminiKey) keyInfo.push('Gemini Key ✓');
    if (s.vscodeModelCount > 0) keyInfo.push(`內建模型 ×${s.vscodeModelCount}`);

    el.qaProviderPill.textContent = `模型：${labelMap[/** @type {keyof typeof labelMap} */ (s.provider)] || s.provider}${keyInfo.length ? ` · ${keyInfo.join(' / ')}` : ''}`;
  }

  /**
   * 新增一則使用者問題泡泡與載入中進度泡泡
   * @param {string} question
   */
  function appendUserQuestionBubble(question) {
    el.qaWelcome.hidden = true;

    const userMsg = document.createElement('article');
    userMsg.className = 'qa-msg qa-msg-user';
    userMsg.textContent = question;
    el.qaMessages.appendChild(userMsg);

    const progressMsg = document.createElement('article');
    progressMsg.className = 'qa-msg qa-msg-assistant';
    progressMsg.setAttribute('role', 'status');
    progressMsg.setAttribute('aria-live', 'polite');
    progressMsg.textContent = '正在檢索相關知識卡…';
    el.qaMessages.appendChild(progressMsg);
    activeProgressMsgEl = progressMsg;

    el.qaMessages.scrollTop = el.qaMessages.scrollHeight;
  }

  /**
   * 渲染 AI 檢索結果與回答內容
   * @param {{
   *   answer: string,
   *   providerLabel: string,
   *   retrievalReason: string,
   *   retrievedCards: Array<{ id: string, title: string, deckName: string, deckUri: string, matchedBy: string, updatedAt: string }>,
   *   totalScannedCards: number
   * }} payload
   */
  function renderAiAnswerBubble(payload) {
    const container = activeProgressMsgEl ?? document.createElement('article');
    container.className = 'qa-msg qa-msg-assistant';
    container.removeAttribute('role');
    container.removeAttribute('aria-live');
    container.replaceChildren();
    activeProgressMsgEl = null;

    const header = document.createElement('div');
    header.className = 'qa-msg-header';
    const providerSpan = document.createElement('span');
    providerSpan.textContent = `✨ ${payload.providerLabel}`;
    const scanSpan = document.createElement('span');
    scanSpan.textContent = `掃描 ${payload.totalScannedCards} 張卡 · 命中 ${payload.retrievedCards.length} 張`;
    header.appendChild(providerSpan);
    header.appendChild(scanSpan);
    container.appendChild(header);

    // 檢索命中的知識卡清單（可點擊直接開啟該卡片！）
    const retrievedBox = document.createElement('div');
    retrievedBox.className = 'retrieved-box';
    const boxTitle = document.createElement('div');
    boxTitle.className = 'retrieved-box-title';
    boxTitle.textContent = payload.retrievedCards.length > 0
      ? `📚 檢索依據知識卡（點擊可開啟檢視／編輯）${payload.retrievalReason ? ` — ${payload.retrievalReason}` : ''}`
      : '📚 本次提問未檢索到直接相關的知識卡';
    retrievedBox.appendChild(boxTitle);

    if (payload.retrievedCards.length > 0) {
      const grid = document.createElement('div');
      grid.className = 'retrieved-cards-grid';
      for (const c of payload.retrievedCards) {
        const citeBtn = document.createElement('button');
        citeBtn.type = 'button';
        citeBtn.className = 'citation-btn';

        const titleNode = document.createElement('strong');
        titleNode.textContent = `《${c.title}》`;
        citeBtn.appendChild(titleNode);

        const metaNode = document.createElement('span');
        metaNode.className = 'citation-deck';
        metaNode.textContent = `${c.deckName} · ${c.matchedBy}`;
        citeBtn.appendChild(metaNode);

        citeBtn.addEventListener('click', () => {
          if (state.viewKind === 'deck' && c.deckUri === state.deckUri) {
            setActiveTab('studio');
            selectCard(c.id);
          } else {
            vscode.postMessage({
              type: 'openReferencedCard',
              deckUri: c.deckUri,
              cardId: c.id,
            });
          }
        });
        grid.appendChild(citeBtn);
      }
      retrievedBox.appendChild(grid);
    }
    container.appendChild(retrievedBox);

    // Markdown 回答本體
    const answerBody = document.createElement('div');
    answerBody.className = 'markdown-body';
    renderMarkdownToDom(answerBody, payload.answer);
    container.appendChild(answerBody);

    if (!container.parentElement) {
      el.qaMessages.appendChild(container);
    }
    el.qaMessages.scrollTop = el.qaMessages.scrollHeight;
  }

  function submitQaQuestion() {
    if (state.qaBusy) return;
    const question = el.qaInput.value.trim();
    if (!question) return;

    state.qaBusy = true;
    el.btnSendQa.disabled = true;
    el.qaInput.value = '';

    appendUserQuestionBubble(question);
    const scopeUri = el.qaScopeSelect.value || '__ALL__';

    vscode.postMessage({
      type: 'askAi',
      question,
      scopeUri,
      history: state.qaHistory.slice(-4),
    });

    state.qaHistory.push({ role: 'user', content: question });
  }

  // --- Event Listeners ---

  el.tabStudioBtn.addEventListener('click', () => setActiveTab('studio'));
  el.tabQaBtn.addEventListener('click', () => setActiveTab('qa'));

  el.layoutEditBtn.addEventListener('click', () => setEditorLayout('edit'));
  el.layoutSplitBtn.addEventListener('click', () => setEditorLayout('split'));
  el.layoutPreviewBtn.addEventListener('click', () => setEditorLayout('preview'));

  el.searchInput.addEventListener('input', () => {
    state.searchQuery = el.searchInput.value;
    renderCardList();
  });

  el.tagFilterSelect.addEventListener('change', () => {
    state.selectedTag = el.tagFilterSelect.value;
    renderCardList();
  });

  el.sortSelect.addEventListener('change', () => {
    state.sortBy = el.sortSelect.value;
    renderCardList();
  });

  // 編輯表單即時更新預覽與 Dirty 狀態
  const onEditorFieldInput = () => {
    el.inputTitle.setCustomValidity('');
    setDirty(true);
    if (state.editorLayout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, el.inputContent.value);
    }
  };
  el.inputTitle.addEventListener('input', onEditorFieldInput);
  el.inputTags.addEventListener('input', onEditorFieldInput);
  el.inputSource.addEventListener('input', onEditorFieldInput);
  el.inputPinned.addEventListener('change', onEditorFieldInput);
  el.inputContent.addEventListener('input', onEditorFieldInput);

  el.cardForm.addEventListener('submit', (e) => {
    e.preventDefault();
    saveCurrentCardEdits();
  });

  // Ctrl+S / Cmd+S 快捷儲存知識卡
  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      if (state.viewKind === 'deck' && state.activeTab === 'studio' && getSelectedCard()) {
        e.preventDefault();
        saveCurrentCardEdits();
      }
    }
  });

  // 新增知識卡 Dialog
  const openAddCardModal = () => {
    el.addCardForm.reset();
    el.newCardTitle.setCustomValidity('');
    el.addCardDialog.returnValue = '';
    el.addCardDialog.showModal();
  };
  el.btnNewCard.addEventListener('click', openAddCardModal);
  el.btnEmptyAddCard.addEventListener('click', openAddCardModal);

  el.newCardTitle.addEventListener('input', () => {
    el.newCardTitle.setCustomValidity('');
  });

  el.addCardForm.addEventListener('submit', (e) => {
    const submitter = /** @type {HTMLButtonElement | null} */ (e.submitter);
    if (submitter && submitter.value === 'cancel') {
      return;
    }
    e.preventDefault();
    const title = el.newCardTitle.value.trim();
    if (!title) {
      el.newCardTitle.setCustomValidity('請輸入知識卡標題');
      el.newCardTitle.reportValidity();
      el.newCardTitle.focus();
      return;
    }
    vscode.postMessage({
      type: 'addCard',
      card: {
        title,
        tags: el.newCardTags.value,
        source: el.newCardSource.value.trim(),
        pinned: el.newCardPinned.checked,
        content: el.newCardContent.value,
      },
    });
    el.addCardDialog.close('created');
  });

  el.addCardDialog.addEventListener('close', () => {
    el.addCardDialog.returnValue = '';
  });

  // 編輯知識卡庫名稱／說明 Dialog
  el.btnEditDeck.addEventListener('click', () => {
    el.deckNameInput.value = state.library.name;
    el.deckDescInput.value = state.library.description || '';
    el.deckNameInput.setCustomValidity('');
    el.editDeckDialog.returnValue = '';
    el.editDeckDialog.showModal();
  });

  el.deckNameInput.addEventListener('input', () => {
    el.deckNameInput.setCustomValidity('');
  });

  el.editDeckForm.addEventListener('submit', (e) => {
    const submitter = /** @type {HTMLButtonElement | null} */ (e.submitter);
    if (submitter && submitter.value === 'cancel') return;
    e.preventDefault();
    const name = el.deckNameInput.value.trim();
    if (!name) {
      el.deckNameInput.setCustomValidity('請輸入知識卡庫名稱');
      el.deckNameInput.reportValidity();
      el.deckNameInput.focus();
      return;
    }
    vscode.postMessage({
      type: 'updateDeckMeta',
      meta: {
        name,
        description: el.deckDescInput.value.trim(),
      },
    });
    el.editDeckDialog.close('saved');
  });

  el.editDeckDialog.addEventListener('close', () => {
    el.editDeckDialog.returnValue = '';
  });

  // 移動知識卡庫位置與切換原始 JSON
  el.btnMoveDeck.addEventListener('click', () => {
    vscode.postMessage({ type: 'requestMoveDeck' });
  });

  el.btnOpenJson.addEventListener('click', () => {
    vscode.postMessage({ type: 'openRawJson' });
  });

  el.btnFixJson.addEventListener('click', () => {
    vscode.postMessage({ type: 'openRawJson' });
  });

  // 刪除知識卡庫與刪除單張知識卡（共用原生 <dialog> 確認，並將預設焦點放在安全的「取消」按鈕）
  el.btnDeleteDeck.addEventListener('click', () => {
    pendingDeleteTarget = { kind: 'deck' };
    el.confirmDeleteTitle.textContent = '確定刪除此知識卡庫？';
    el.confirmDeleteDesc.textContent = `即將刪除「${state.library.name}」(${state.relativePath}) 及其內含的 ${state.cards.length} 張知識卡。`;
    el.confirmDeleteDialog.returnValue = '';
    el.confirmDeleteDialog.showModal();
  });

  el.btnDeleteCard.addEventListener('click', () => {
    const card = getSelectedCard();
    if (!card) return;
    pendingDeleteTarget = { kind: 'card', cardId: card.id };
    el.confirmDeleteTitle.textContent = '確定刪除此張知識卡？';
    el.confirmDeleteDesc.textContent = `即將從卡庫移除知識卡《${card.title}》。您隨時可透過 Ctrl+Z 復原文件變更。`;
    el.confirmDeleteDialog.returnValue = '';
    el.confirmDeleteDialog.showModal();
  });

  el.confirmDeleteDialog.addEventListener('close', () => {
    const choice = el.confirmDeleteDialog.returnValue;
    el.confirmDeleteDialog.returnValue = '';
    if (choice === 'confirm' && pendingDeleteTarget) {
      if (pendingDeleteTarget.kind === 'card' && pendingDeleteTarget.cardId) {
        vscode.postMessage({
          type: 'deleteCard',
          cardId: pendingDeleteTarget.cardId,
        });
      } else if (pendingDeleteTarget.kind === 'deck') {
        vscode.postMessage({ type: 'requestDeleteDeck' });
      }
    }
    pendingDeleteTarget = null;
  });

  // 移動知識卡至其他知識卡庫 Dialog
  el.btnMoveCard.addEventListener('click', () => {
    const card = getSelectedCard();
    if (!card) return;

    el.moveTargetSelect.replaceChildren();
    const otherDecks = state.workspaceDecks.filter((d) => d.uri !== state.deckUri);

    for (const d of otherDecks) {
      const opt = document.createElement('option');
      opt.value = d.uri;
      opt.textContent = `${d.name} (${d.cardCount} 張卡 · ${d.relativePath})`;
      el.moveTargetSelect.appendChild(opt);
    }

    const createNewOpt = document.createElement('option');
    createNewOpt.value = '__CREATE_NEW__';
    createNewOpt.textContent = '＋ 建立新知識卡庫並移入…';
    el.moveTargetSelect.appendChild(createNewOpt);

    const isCreatingNew = el.moveTargetSelect.value === '__CREATE_NEW__';
    el.newTargetDeckGroup.hidden = !isCreatingNew;
    el.newTargetDeckName.value = '';
    el.newTargetDeckName.setCustomValidity('');

    el.moveCardDialog.returnValue = '';
    el.moveCardDialog.showModal();
  });

  el.moveTargetSelect.addEventListener('change', () => {
    el.newTargetDeckGroup.hidden = el.moveTargetSelect.value !== '__CREATE_NEW__';
  });

  el.newTargetDeckName.addEventListener('input', () => {
    el.newTargetDeckName.setCustomValidity('');
  });

  el.moveCardForm.addEventListener('submit', (e) => {
    const submitter = /** @type {HTMLButtonElement | null} */ (e.submitter);
    if (submitter && submitter.value === 'cancel') return;
    e.preventDefault();

    const card = getSelectedCard();
    if (!card) return;

    const targetValue = el.moveTargetSelect.value;
    if (targetValue === '__CREATE_NEW__') {
      const newName = el.newTargetDeckName.value.trim();
      if (!newName) {
        el.newTargetDeckName.setCustomValidity('請輸入新知識卡庫名稱');
        el.newTargetDeckName.reportValidity();
        el.newTargetDeckName.focus();
        return;
      }
      vscode.postMessage({
        type: 'moveCard',
        cardId: card.id,
        createNewDeckName: newName,
      });
    } else {
      vscode.postMessage({
        type: 'moveCard',
        cardId: card.id,
        targetDeckUri: targetValue,
      });
    }
    el.moveCardDialog.close('moved');
  });

  el.moveCardDialog.addEventListener('close', () => {
    el.moveCardDialog.returnValue = '';
  });

  // AI 模型設定 Dialog
  el.btnOpenAiSettings.addEventListener('click', () => {
    const s = state.aiStatus;
    el.aiProviderSelect.value = s.provider || 'auto';
    el.aiBaseUrlInput.value = s.baseUrl || 'https://api.openai.com/v1';
    el.aiModelInput.value = s.model || '';
    el.aiMaxCardsInput.value = String(s.maxRetrievedCards || 6);
    el.aiUseLlmCheck.checked = Boolean(s.useLlmRetrieval);
    el.aiOpenaiKeyInput.value = '';
    el.aiGeminiKeyInput.value = '';
    el.aiKeyStatusHint.textContent = [
      `OpenAI Key：${s.hasOpenaiKey ? '已加密儲存（留空保留，輸入 CLEAR 可清除）' : '未設定'}`,
      `Gemini Key：${s.hasGeminiKey ? '已加密儲存（留空保留，輸入 CLEAR 可清除）' : '未設定'}`,
      `VS Code 內建模型：偵測到 ${s.vscodeModelCount} 個`,
    ].join(' ｜ ');

    el.aiSettingsDialog.returnValue = '';
    el.aiSettingsDialog.showModal();
  });

  el.aiSettingsForm.addEventListener('submit', (e) => {
    const submitter = /** @type {HTMLButtonElement | null} */ (e.submitter);
    if (submitter && submitter.value === 'cancel') return;
    e.preventDefault();

    const openaiVal = el.aiOpenaiKeyInput.value.trim();
    const geminiVal = el.aiGeminiKeyInput.value.trim();

    vscode.postMessage({
      type: 'saveAiSettings',
      settings: {
        provider: el.aiProviderSelect.value,
        baseUrl: el.aiBaseUrlInput.value.trim() || 'https://api.openai.com/v1',
        model: el.aiModelInput.value.trim(),
        maxRetrievedCards: Number(el.aiMaxCardsInput.value) || 6,
        useLlmRetrieval: el.aiUseLlmCheck.checked,
        openaiApiKey: openaiVal.toUpperCase() === 'CLEAR' ? '__CLEAR__' : openaiVal,
        geminiApiKey: geminiVal.toUpperCase() === 'CLEAR' ? '__CLEAR__' : geminiVal,
      },
    });
    el.aiSettingsDialog.close('saved');
  });

  el.aiSettingsDialog.addEventListener('close', () => {
    el.aiSettingsDialog.returnValue = '';
  });

  // AI 問答送出與中文輸入法安全 Enter 處理（遵循 Modern Web Guidance: ime-safe-enter-submit）
  /** @type {number | null} */
  let lastCompositionEndAt = null;
  el.qaInput.addEventListener('compositionend', (event) => {
    lastCompositionEndAt = event.timeStamp;
  });

  el.qaInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (lastCompositionEndAt !== null && Math.abs(event.timeStamp - lastCompositionEndAt) < 50) {
        return;
      }
      event.preventDefault();
      el.qaForm.requestSubmit();
    }
  });

  el.qaForm.addEventListener('submit', (e) => {
    e.preventDefault();
    submitQaQuestion();
  });

  el.btnClearQa.addEventListener('click', () => {
    state.qaHistory = [];
    activeProgressMsgEl = null;
    for (const child of Array.from(el.qaMessages.children)) {
      if (child !== el.qaWelcome) {
        child.remove();
      }
    }
    el.qaWelcome.hidden = false;
  });

  // 範例快速提問按鈕
  document.querySelectorAll('[data-sample-question]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const q = btn.getAttribute('data-sample-question') || '';
      if (q) {
        el.qaInput.value = q;
        submitQaQuestion();
      }
    });
  });

  // --- 接收來自 Extension Host 的訊息 ---
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'syncDeck': {
        state.deckUri = msg.deckUri || state.deckUri;
        state.relativePath = msg.relativePath || state.relativePath;
        state.parseError = msg.parseError || null;
        if (msg.deck) {
          state.library = msg.deck.library;
          state.cards = Array.isArray(msg.deck.cards) ? msg.deck.cards : [];
        }
        if (Array.isArray(msg.workspaceDecks)) {
          state.workspaceDecks = msg.workspaceDecks;
        }
        if (msg.aiStatus) {
          state.aiStatus = msg.aiStatus;
        }

        renderHeader();
        renderTagFilterOptions();
        renderQaScopeOptions();
        renderAiStatusSummary();

        const targetId = msg.focusCardId
          ?? (state.cards.some((c) => c.id === state.selectedCardId)
            ? state.selectedCardId
            : (state.cards[0]?.id ?? null));

        selectCard(targetId, { preserveDirtyIfSame: !msg.focusCardId });

        if (msg.switchToTab === 'qa' || msg.switchToTab === 'studio') {
          setActiveTab(msg.switchToTab);
        }
        if (msg.toast) {
          showToast(msg.toast);
        }
        break;
      }

      case 'syncStandaloneQa': {
        if (Array.isArray(msg.workspaceDecks)) {
          state.workspaceDecks = msg.workspaceDecks;
        }
        if (msg.aiStatus) {
          state.aiStatus = msg.aiStatus;
        }
        renderHeader();
        renderQaScopeOptions();
        if (msg.preferredScopeUri) {
          const exists = Array.from(el.qaScopeSelect.options).some((o) => o.value === msg.preferredScopeUri);
          if (exists) {
            el.qaScopeSelect.value = msg.preferredScopeUri;
          }
        }
        renderAiStatusSummary();
        if (msg.toast) {
          showToast(msg.toast);
        }
        break;
      }

      case 'focusCard': {
        if (msg.cardId) {
          setActiveTab('studio');
          selectCard(msg.cardId);
        }
        break;
      }

      case 'switchToQa': {
        setActiveTab('qa');
        break;
      }

      case 'qaProgress': {
        if (activeProgressMsgEl && msg.message) {
          activeProgressMsgEl.textContent = msg.message;
        }
        break;
      }

      case 'qaResult': {
        state.qaBusy = false;
        el.btnSendQa.disabled = false;
        renderAiAnswerBubble(msg.result);
        if (msg.result && typeof msg.result.answer === 'string') {
          state.qaHistory.push({ role: 'assistant', content: msg.result.answer });
        }
        break;
      }

      case 'qaError': {
        state.qaBusy = false;
        el.btnSendQa.disabled = false;
        renderAiAnswerBubble({
          answer: `⚠️ **AI 檢索或回答時發生錯誤**\n\n${msg.error || '未知錯誤'}\n\n您可以點擊右上角「⚙ AI 模型設定」檢查模型名稱、端點網址或 API Key。`,
          providerLabel: '錯誤通知',
          retrievalReason: '',
          retrievedCards: [],
          totalScannedCards: 0,
        });
        break;
      }

      case 'toast': {
        if (msg.message) showToast(msg.message);
        break;
      }
    }
  });

  // 初始化預設版面並通知 Extension Host 已就緒
  setEditorLayout('split');
  setActiveTab(state.activeTab);
  vscode.postMessage({ type: 'ready' });
})();
