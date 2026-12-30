// @ts-check
'use strict';

(function initKnowledgeCardsWebview() {
  // @ts-ignore
  const vscode = acquireVsCodeApi();
  // @ts-ignore
  const renderMarkdownToDom = window.renderMarkdownToDom;
  // @ts-ignore
  const TableNormalizer = window.TableNormalizer;
  // @ts-ignore
  const createKnowledgeCardsIme = window.createKnowledgeCardsIme;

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
    /** @type {'create' | 'edit'} */
    editorMode: 'create',
    /** @type {'edit' | 'preview' | 'split'} */
    editorLayout: 'split',
    /** @type {'compact' | 'expanded'} */
    browserView: 'compact',
    deckUri: '',
    relativePath: '',
    storageDisplayPath: 'knowledge-cards',
    autoNormalizePastedTables: true,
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
    // Review Flashcard State
    /** @type {CardItem[]} */
    reviewQueue: [],
    reviewIndex: 0,
    reviewRevealed: false,
  };

  // --- DOM Elements ---
  const el = {
    headerTitle: /** @type {HTMLElement} */ (document.getElementById('header-title')),
    headerExtBadge: /** @type {HTMLElement} */ (document.getElementById('header-ext-badge')),
    btnStorageFolder: /** @type {HTMLButtonElement} */ (document.getElementById('btn-storage-folder')),
    headerSubtitle: /** @type {HTMLElement} */ (document.getElementById('header-subtitle')),

    imeEnableToggle: /** @type {HTMLInputElement} */ (document.getElementById('ime-enable-toggle')),
    imeSubcontrols: /** @type {HTMLElement} */ (document.getElementById('ime-subcontrols')),
    imeModeBtn: /** @type {HTMLButtonElement} */ (document.getElementById('ime-mode-btn')),
    imeSchemeSelect: /** @type {HTMLSelectElement} */ (document.getElementById('ime-scheme-select')),
    imeWidthBtn: /** @type {HTMLButtonElement} */ (document.getElementById('ime-width-btn')),

    btnCopyPath: /** @type {HTMLButtonElement} */ (document.getElementById('btn-copy-path')),
    btnReviewMode: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-mode')),
    btnEditDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-edit-deck')),
    btnMoveDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-move-deck')),
    btnOpenJson: /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-json')),
    btnDeleteDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-delete-deck')),

    errorBanner: /** @type {HTMLElement} */ (document.getElementById('error-banner')),
    errorBannerText: /** @type {HTMLElement} */ (document.getElementById('error-banner-text')),
    btnFixJson: /** @type {HTMLButtonElement} */ (document.getElementById('btn-fix-json')),

    // Left Pane: Create / Edit Card
    editorPaneHeading: /** @type {HTMLElement} */ (document.getElementById('editor-pane-heading')),
    dirtyBadge: /** @type {HTMLElement} */ (document.getElementById('dirty-badge')),
    timestampsBar: /** @type {HTMLElement} */ (document.getElementById('timestamps-bar')),
    createdAtText: /** @type {HTMLElement} */ (document.getElementById('card-created-at')),
    updatedAtText: /** @type {HTMLElement} */ (document.getElementById('card-updated-at')),

    btnSwitchCreate: /** @type {HTMLButtonElement} */ (document.getElementById('btn-switch-create')),
    btnResetCreate: /** @type {HTMLButtonElement} */ (document.getElementById('btn-reset-create')),
    btnSaveCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-save-card')),
    btnMoveCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-move-card')),
    btnDeleteCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-delete-card')),

    cardForm: /** @type {HTMLFormElement} */ (document.getElementById('card-edit-form')),
    inputTitle: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-title')),
    inputTags: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-tags')),
    inputSource: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-source')),
    btnOpenSource: /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-source')),
    inputPinned: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-pinned')),
    inputContent: /** @type {HTMLTextAreaElement} */ (document.getElementById('edit-card-content')),
    btnNormalizeTables: /** @type {HTMLButtonElement} */ (document.getElementById('btn-normalize-tables')),
    markdownPreview: /** @type {HTMLElement} */ (document.getElementById('card-markdown-preview')),
    contentWorkspace: /** @type {HTMLElement} */ (document.getElementById('content-workspace')),
    layoutEditBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-edit-btn')),
    layoutSplitBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-split-btn')),
    layoutPreviewBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-preview-btn')),

    // Right Pane: View / Search Cards
    cardsCountBadge: /** @type {HTMLElement} */ (document.getElementById('cards-count-badge')),
    viewCompactBtn: /** @type {HTMLButtonElement} */ (document.getElementById('view-compact-btn')),
    viewExpandedBtn: /** @type {HTMLButtonElement} */ (document.getElementById('view-expanded-btn')),
    searchInput: /** @type {HTMLInputElement} */ (document.getElementById('card-search-input')),
    tagFilterSelect: /** @type {HTMLSelectElement} */ (document.getElementById('tag-filter-select')),
    sortSelect: /** @type {HTMLSelectElement} */ (document.getElementById('sort-select')),
    cardList: /** @type {HTMLUListElement} */ (document.getElementById('card-list')),

    // Dialogs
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

    reviewDialog: /** @type {HTMLDialogElement} */ (document.getElementById('review-dialog')),
    reviewProgressText: /** @type {HTMLElement} */ (document.getElementById('review-progress-text')),
    reviewCardTitle: /** @type {HTMLElement} */ (document.getElementById('review-card-title')),
    reviewCardTags: /** @type {HTMLElement} */ (document.getElementById('review-card-tags')),
    reviewAnswerPlaceholder: /** @type {HTMLElement} */ (document.getElementById('review-answer-placeholder')),
    reviewCardAnswer: /** @type {HTMLElement} */ (document.getElementById('review-card-answer')),
    btnReviewPrev: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-prev')),
    btnReviewFlip: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-flip')),
    btnReviewNext: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-next')),
    btnReviewEdit: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-edit')),

    toastStatus: /** @type {HTMLElement} */ (document.getElementById('toast-status')),
  };

  /** @type {{ kind: 'card' | 'deck', cardId?: string } | null} */
  let pendingDeleteTarget = null;
  /** @type {number | undefined} */
  let toastTimer;

  // --- 內建離線中文輸入法初始化 ---
  const ime = typeof createKnowledgeCardsIme === 'function'
    ? createKnowledgeCardsIme({
        postMessage: (/** @type {any} */ msg) => vscode.postMessage(msg),
        onStateChange: (/** @type {{ enabled: boolean, chinese: boolean, scheme: string, fullWidth: boolean }} */ snap) => {
          el.imeEnableToggle.checked = snap.enabled;
          el.imeSubcontrols.hidden = !snap.enabled;
          el.imeModeBtn.textContent = snap.chinese ? '中' : '英';
          el.imeModeBtn.classList.toggle('ime-mode-active', snap.chinese);
          if (el.imeSchemeSelect.value !== snap.scheme) {
            el.imeSchemeSelect.value = snap.scheme;
          }
          el.imeWidthBtn.textContent = snap.fullWidth ? '全' : '半';
        },
      })
    : null;

  if (ime) {
    ime.start();
  }

  el.imeEnableToggle.addEventListener('change', () => {
    if (ime) {
      ime.setEnabled(el.imeEnableToggle.checked, true);
      showToast(el.imeEnableToggle.checked ? '已啟用內建中文輸入法（按 Shift 切換中／英）' : '已停用內建中文輸入法');
    }
  });

  el.imeModeBtn.addEventListener('click', () => {
    if (ime) ime.toggle();
  });

  el.imeSchemeSelect.addEventListener('change', () => {
    if (ime) ime.setScheme(el.imeSchemeSelect.value);
  });

  el.imeWidthBtn.addEventListener('click', () => {
    if (ime) ime.toggleWidth();
  });

  // --- Helper Functions ---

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
    }, 2500);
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

  function updateSourceJumpVisibility() {
    const val = el.inputSource.value.trim();
    const looksLikePath = Boolean(val) && (/[/\\.]/.test(val) || /:\d+/.test(val));
    el.btnOpenSource.hidden = !looksLikePath;
  }

  /**
   * 切換內文編輯器顯示版面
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

  /**
   * 切換右側查看清單的檢視密度（摘要清單 vs 展開閱讀）
   * @param {'compact' | 'expanded'} mode
   */
  function setBrowserView(mode) {
    state.browserView = mode;
    el.viewCompactBtn.setAttribute('aria-pressed', String(mode === 'compact'));
    el.viewExpandedBtn.setAttribute('aria-pressed', String(mode === 'expanded'));
    renderCardList();
  }

  /**
   * 切換左側區塊至「建立新知識卡」模式
   * @param {{ focusTitle?: boolean }} [opts]
   */
  function enterCreateMode(opts = {}) {
    if (state.editorMode === 'edit' && state.isDirty && getSelectedCard()) {
      submitEditorForm();
    }
    state.editorMode = 'create';
    state.selectedCardId = null;

    el.editorPaneHeading.textContent = '＋ 建立新知識卡';
    el.timestampsBar.hidden = true;
    el.btnSwitchCreate.hidden = true;
    el.btnResetCreate.hidden = false;
    el.btnMoveCard.hidden = true;
    el.btnDeleteCard.hidden = true;
    el.btnSaveCard.textContent = '＋ 新增至卡庫 (Ctrl+S)';

    el.cardForm.reset();
    el.inputTitle.setCustomValidity('');
    updateSourceJumpVisibility();
    setDirty(false);
    if (state.editorLayout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, '');
    }
    renderCardList();
    if (opts.focusTitle) {
      el.inputTitle.focus();
    }
  }

  /**
   * 載入指定知識卡至左側區塊進行編輯
   * @param {string} cardId
   * @param {{ preserveDirtyIfSame?: boolean }} [opts]
   */
  function enterEditMode(cardId, opts = {}) {
    const card = state.cards.find((c) => c.id === cardId);
    if (!card) {
      enterCreateMode();
      return;
    }

    if (opts.preserveDirtyIfSame && state.editorMode === 'edit' && state.isDirty && cardId === state.selectedCardId) {
      el.createdAtText.textContent = `建立時間：${formatDateTime(card.createdAt)}`;
      el.updatedAtText.textContent = `上次修改：${formatDateTime(card.updatedAt)}`;
      renderCardList();
      return;
    }

    state.editorMode = 'edit';
    state.selectedCardId = card.id;

    el.editorPaneHeading.textContent = '✎ 編輯知識卡';
    el.timestampsBar.hidden = false;
    el.createdAtText.textContent = `建立時間：${formatDateTime(card.createdAt)}`;
    el.updatedAtText.textContent = `上次修改：${formatDateTime(card.updatedAt)}`;

    el.btnSwitchCreate.hidden = false;
    el.btnResetCreate.hidden = true;
    el.btnMoveCard.hidden = false;
    el.btnDeleteCard.hidden = false;
    el.btnSaveCard.textContent = '儲存修改 (Ctrl+S)';

    el.inputTitle.value = card.title;
    el.inputTitle.setCustomValidity('');
    el.inputTags.value = card.tags.join(', ');
    el.inputSource.value = card.source || '';
    el.inputPinned.checked = Boolean(card.pinned);
    el.inputContent.value = card.content;
    updateSourceJumpVisibility();
    setDirty(false);

    if (state.editorLayout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, card.content);
    }
    renderCardList();
  }

  function renderHeader() {
    el.headerTitle.textContent = state.library.name || '知識卡庫';
    el.headerExtBadge.textContent = '.kcards';
    el.btnStorageFolder.textContent = `📁 ${state.storageDisplayPath || 'knowledge-cards'}`;
    el.headerSubtitle.replaceChildren();

    const parts = [
      `${state.cards.length} 張知識卡`,
      state.relativePath ? `檔案：${state.relativePath}` : '',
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
    el.cardsCountBadge.textContent = state.cards.length === visibleCards.length
      ? `${state.cards.length}`
      : `${visibleCards.length} / ${state.cards.length}`;
    el.cardList.replaceChildren();

    if (visibleCards.length === 0) {
      const li = document.createElement('li');
      li.className = 'hint-text';
      li.textContent = state.cards.length === 0
        ? '此卡庫目前尚無知識卡，請直接在左側「建立新知識卡」輸入標題與筆記並儲存！'
        : '找不到符合搜尋／標籤條件的知識卡。';
      el.cardList.appendChild(li);
      return;
    }

    for (const card of visibleCards) {
      const li = document.createElement('li');
      li.className = 'card-list-item';

      if (state.browserView === 'expanded') {
        const article = document.createElement('article');
        article.className = 'card-expanded-article';
        article.dataset.active = String(card.id === state.selectedCardId);

        const head = document.createElement('div');
        head.className = 'card-expanded-header';

        const h3 = document.createElement('h3');
        h3.className = 'card-expanded-title';
        h3.textContent = `${card.pinned ? '★ ' : ''}${card.title || '未命名知識卡'}`;
        head.appendChild(h3);

        const actions = document.createElement('div');
        actions.className = 'header-controls';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-sm';
        editBtn.textContent = '✎ 載入左側編輯';
        editBtn.addEventListener('click', () => {
          if (state.editorMode === 'edit' && state.isDirty) submitEditorForm();
          enterEditMode(card.id);
        });

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-sm';
        copyBtn.textContent = '複製';
        copyBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(`# ${card.title}\n\n${card.content}`).then(() => {
            showToast(`已複製《${card.title}》內容`);
          });
        });

        actions.append(editBtn, copyBtn);
        head.appendChild(actions);
        article.appendChild(head);

        const metaRow = document.createElement('div');
        metaRow.className = 'card-expanded-meta';

        if (card.tags.length > 0) {
          const tagWrap = document.createElement('div');
          tagWrap.className = 'tag-list';
          card.tags.forEach((t) => {
            const chip = document.createElement('span');
            chip.className = 'tag-chip';
            chip.textContent = `#${t}`;
            tagWrap.appendChild(chip);
          });
          metaRow.appendChild(tagWrap);
        }

        if (card.source) {
          const srcBtn = document.createElement('button');
          srcBtn.type = 'button';
          srcBtn.className = 'source-link-btn';
          srcBtn.textContent = `↗ ${card.source}`;
          srcBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'openSourceLocation', source: card.source });
          });
          metaRow.appendChild(srcBtn);
        }

        const timeInfo = document.createElement('span');
        timeInfo.textContent = `建立：${formatDateTime(card.createdAt)} · 修改：${formatDateTime(card.updatedAt)}`;
        metaRow.appendChild(timeInfo);
        article.appendChild(metaRow);

        const body = document.createElement('div');
        body.className = 'markdown-body';
        renderMarkdownToDom(body, card.content);
        article.appendChild(body);

        li.appendChild(article);
        el.cardList.appendChild(li);
        continue;
      }

      // 摘要清單模式
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'card-select-btn';
      btn.setAttribute('aria-current', String(card.id === state.selectedCardId));
      btn.addEventListener('click', () => {
        if (state.editorMode === 'edit' && state.isDirty && state.selectedCardId !== card.id) {
          submitEditorForm();
        }
        enterEditMode(card.id);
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
        snippet.textContent = card.content.replace(/\s+/g, ' ').trim().slice(0, 110);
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

  function submitEditorForm() {
    if (ime && ime.composing) {
      ime.flush();
    }
    const title = el.inputTitle.value.trim();
    if (!title) {
      el.inputTitle.setCustomValidity('請輸入知識卡標題');
      el.inputTitle.reportValidity();
      el.inputTitle.focus();
      return;
    }
    el.inputTitle.setCustomValidity('');

    const payload = {
      title,
      tags: el.inputTags.value,
      source: el.inputSource.value.trim(),
      pinned: el.inputPinned.checked,
      content: el.inputContent.value,
    };

    if (state.editorMode === 'create' || !state.selectedCardId) {
      vscode.postMessage({
        type: 'addCard',
        card: payload,
      });
      setDirty(false);
      return;
    }

    vscode.postMessage({
      type: 'updateCard',
      cardId: state.selectedCardId,
      patch: payload,
    });
    setDirty(false);
  }

  /**
   * 判斷 textarea 游標目前是否位於未閉合的 ``` 程式碼區塊內
   * @param {HTMLTextAreaElement} textarea
   * @returns {boolean}
   */
  function isCursorInsideCodeFence(textarea) {
    const before = textarea.value.slice(0, textarea.selectionStart ?? 0);
    const fences = before.match(/^\s*```/gm);
    return Boolean(fences && fences.length % 2 === 1);
  }

  /**
   * 以支援 Ctrl+Z 復原的方式將文字寫入 textarea 選取範圍
   * @param {HTMLTextAreaElement} textarea
   * @param {string} text
   */
  function insertUndoableText(textarea, text) {
    textarea.focus();
    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, text);
    } catch {
      inserted = false;
    }
    if (!inserted) {
      const start = textarea.selectionStart ?? textarea.value.length;
      const end = textarea.selectionEnd ?? start;
      textarea.setRangeText(text, start, end, 'end');
      textarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  }

  // --- 表格貼上智慧修復與手動對齊 ---
  el.inputContent.addEventListener('paste', (e) => {
    if (!state.autoNormalizePastedTables || !TableNormalizer) return;
    if (isCursorInsideCodeFence(el.inputContent)) return;

    const clip = e.clipboardData;
    if (!clip) return;

    const htmlData = clip.getData('text/html');
    const plainData = clip.getData('text/plain');

    // 1. 優先檢查從 ChipAgents 網頁介面複製的純 HTML <table>
    const fromHtml = htmlData ? TableNormalizer.convertClipboardHtmlTable(htmlData) : null;
    if (fromHtml) {
      e.preventDefault();
      insertUndoableText(el.inputContent, fromHtml);
      showToast('已自動將網頁表格轉為對齊的 Markdown 表格（Ctrl+Z 可還原）');
      return;
    }

    // 2. 檢查從 Claude Code CLI / ChipAgents 終端機複製的框線表格、TSV 或底線報表
    if (plainData) {
      const res = TableNormalizer.normalizeTablesInText(plainData);
      if (res.changed) {
        e.preventDefault();
        insertUndoableText(el.inputContent, res.text);
        showToast('已自動修復並對齊貼上的表格（Ctrl+Z 可還原）');
      }
    }
  });

  el.btnNormalizeTables.addEventListener('click', () => {
    if (!TableNormalizer) return;
    if (ime && ime.composing) ime.flush();

    const start = el.inputContent.selectionStart ?? 0;
    const end = el.inputContent.selectionEnd ?? 0;
    const hasSelection = end > start;
    const targetText = hasSelection
      ? el.inputContent.value.slice(start, end)
      : el.inputContent.value;

    const res = TableNormalizer.normalizeTablesInText(targetText);
    if (!res.changed) {
      showToast('目前內文沒有需要修復或重新對齊的表格');
      return;
    }

    if (!hasSelection) {
      el.inputContent.setSelectionRange(0, el.inputContent.value.length);
    }
    insertUndoableText(el.inputContent, res.text);
    showToast('已修復並依中日韓字寬對齊表格');
  });

  // --- 翻卡複習模式 (Active Recall) ---
  function renderReviewStep() {
    const total = state.reviewQueue.length;
    if (total === 0) return;
    const idx = Math.max(0, Math.min(total - 1, state.reviewIndex));
    state.reviewIndex = idx;
    const card = state.reviewQueue[idx];

    el.reviewProgressText.textContent = `${idx + 1} / ${total}`;
    el.reviewCardTitle.textContent = card.title;
    el.reviewCardTags.replaceChildren();
    card.tags.forEach((t) => {
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.textContent = `#${t}`;
      el.reviewCardTags.appendChild(chip);
    });

    el.reviewAnswerPlaceholder.hidden = state.reviewRevealed;
    el.reviewCardAnswer.hidden = !state.reviewRevealed;
    el.btnReviewFlip.textContent = state.reviewRevealed ? '隱藏解答 (Space)' : '顯示內文解答 (Space)';
    el.btnReviewPrev.disabled = idx === 0;
    el.btnReviewNext.disabled = idx === total - 1;

    if (state.reviewRevealed) {
      renderMarkdownToDom(el.reviewCardAnswer, card.content);
    }
  }

  el.btnReviewMode.addEventListener('click', () => {
    const queue = getFilteredSortedCards();
    if (queue.length === 0) {
      showToast('目前沒有可複習的知識卡');
      return;
    }
    state.reviewQueue = queue;
    state.reviewIndex = 0;
    state.reviewRevealed = false;
    renderReviewStep();
    el.reviewDialog.showModal();
  });

  el.btnReviewFlip.addEventListener('click', () => {
    state.reviewRevealed = !state.reviewRevealed;
    renderReviewStep();
  });

  el.btnReviewPrev.addEventListener('click', () => {
    if (state.reviewIndex > 0) {
      state.reviewIndex -= 1;
      state.reviewRevealed = false;
      renderReviewStep();
    }
  });

  el.btnReviewNext.addEventListener('click', () => {
    if (state.reviewIndex < state.reviewQueue.length - 1) {
      state.reviewIndex += 1;
      state.reviewRevealed = false;
      renderReviewStep();
    }
  });

  el.btnReviewEdit.addEventListener('click', () => {
    const card = state.reviewQueue[state.reviewIndex];
    el.reviewDialog.close();
    if (card) {
      enterEditMode(card.id);
      el.inputContent.focus();
    }
  });

  el.reviewDialog.addEventListener('keydown', (e) => {
    if (e.key === ' ' && document.activeElement?.tagName !== 'BUTTON') {
      e.preventDefault();
      state.reviewRevealed = !state.reviewRevealed;
      renderReviewStep();
    } else if (e.key === 'ArrowRight' && state.reviewIndex < state.reviewQueue.length - 1) {
      state.reviewIndex += 1;
      state.reviewRevealed = false;
      renderReviewStep();
    } else if (e.key === 'ArrowLeft' && state.reviewIndex > 0) {
      state.reviewIndex -= 1;
      state.reviewRevealed = false;
      renderReviewStep();
    }
  });

  // --- 一般事件綁定 ---

  el.layoutEditBtn.addEventListener('click', () => setEditorLayout('edit'));
  el.layoutSplitBtn.addEventListener('click', () => setEditorLayout('split'));
  el.layoutPreviewBtn.addEventListener('click', () => setEditorLayout('preview'));

  el.viewCompactBtn.addEventListener('click', () => setBrowserView('compact'));
  el.viewExpandedBtn.addEventListener('click', () => setBrowserView('expanded'));

  el.btnSwitchCreate.addEventListener('click', () => enterCreateMode({ focusTitle: true }));
  el.btnResetCreate.addEventListener('click', () => {
    el.cardForm.reset();
    el.inputTitle.setCustomValidity('');
    updateSourceJumpVisibility();
    setDirty(false);
    if (state.editorLayout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, '');
    }
    el.inputTitle.focus();
  });

  el.btnStorageFolder.addEventListener('click', () => {
    vscode.postMessage({ type: 'requestSelectStorageFolder' });
  });

  el.btnCopyPath.addEventListener('click', () => {
    vscode.postMessage({ type: 'requestCopyDeckPath' });
  });

  el.btnOpenSource.addEventListener('click', () => {
    const src = el.inputSource.value.trim();
    if (src) {
      vscode.postMessage({ type: 'openSourceLocation', source: src });
    }
  });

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

  const onEditorFieldInput = () => {
    el.inputTitle.setCustomValidity('');
    updateSourceJumpVisibility();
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
    submitEditorForm();
  });

  window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      submitEditorForm();
    }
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
    if (ime && ime.composing) ime.flush();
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

  el.btnMoveDeck.addEventListener('click', () => {
    vscode.postMessage({ type: 'requestMoveDeck' });
  });

  el.btnOpenJson.addEventListener('click', () => {
    vscode.postMessage({ type: 'openRawJson' });
  });

  el.btnFixJson.addEventListener('click', () => {
    vscode.postMessage({ type: 'openRawJson' });
  });

  // 刪除知識卡庫與刪除單張知識卡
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
    createNewOpt.textContent = '＋ 在統一資料夾建立新知識卡庫並移入…';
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
    if (ime && ime.composing) ime.flush();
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

  // --- 接收來自 Extension Host 的訊息 ---
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'syncDeck': {
        state.deckUri = msg.deckUri || state.deckUri;
        state.relativePath = msg.relativePath || state.relativePath;
        state.storageDisplayPath = msg.storageDisplayPath || state.storageDisplayPath;
        if (typeof msg.autoNormalizePastedTables === 'boolean') {
          state.autoNormalizePastedTables = msg.autoNormalizePastedTables;
        }
        state.parseError = msg.parseError || null;
        if (msg.deck) {
          state.library = msg.deck.library;
          state.cards = Array.isArray(msg.deck.cards) ? msg.deck.cards : [];
        }
        if (Array.isArray(msg.workspaceDecks)) {
          state.workspaceDecks = msg.workspaceDecks;
        }
        if (msg.imeBootstrap && ime) {
          ime.applyHostConfig(msg.imeBootstrap);
        }

        renderHeader();
        renderTagFilterOptions();

        if (msg.startCreateMode) {
          enterCreateMode({ focusTitle: true });
        } else if (msg.focusCardId) {
          enterEditMode(msg.focusCardId);
        } else if (state.editorMode === 'edit' && state.selectedCardId && state.cards.some((c) => c.id === state.selectedCardId)) {
          enterEditMode(state.selectedCardId, { preserveDirtyIfSame: true });
        } else if (state.editorMode === 'create') {
          renderCardList();
        } else if (state.cards.length > 0) {
          enterEditMode(state.cards[0].id);
        } else {
          enterCreateMode();
        }

        if (msg.toast) {
          showToast(msg.toast);
        }
        break;
      }

      case 'focusCard': {
        if (msg.cardId) {
          enterEditMode(msg.cardId);
        }
        break;
      }

      case 'enterCreateMode': {
        enterCreateMode({ focusTitle: true });
        break;
      }

      case 'imeConfigChanged': {
        if (ime && msg.imeBootstrap) {
          ime.applyHostConfig(msg.imeBootstrap);
        }
        break;
      }

      case 'imeDictLoaded': {
        if (ime) {
          ime.receiveDictResponse(msg);
        }
        break;
      }

      case 'toast': {
        if (msg.message) showToast(msg.message);
        break;
      }
    }
  });

  setEditorLayout('split');
  enterCreateMode();
  vscode.postMessage({ type: 'ready' });
})();
