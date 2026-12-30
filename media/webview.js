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
  // @ts-ignore
  const KCardsI18n = window.KCardsI18n;

  const DEFAULT_LEFT_PCT = 75;
  const MIN_LEFT_PCT = 32;
  const MAX_LEFT_PCT = 85;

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

  const persistedUi = vscode.getState() || {};
  const initAttrLang = document.documentElement.dataset.uiLang || 'en';

  const state = {
    /** @type {'en' | 'zh-TW'} */
    lang: KCardsI18n ? KCardsI18n.normalizeLang(initAttrLang) : 'en',
    /** @type {'create' | 'edit'} */
    editorMode: 'create',
    /** @type {'edit' | 'preview' | 'split'} */
    editorLayout: 'split',
    /** @type {'compact' | 'expanded'} */
    browserView: 'compact',
    leftPct: typeof persistedUi.leftPct === 'number'
      ? Math.max(MIN_LEFT_PCT, Math.min(MAX_LEFT_PCT, persistedUi.leftPct))
      : DEFAULT_LEFT_PCT,
    deckUri: '',
    relativePath: '',
    storageDisplayPath: 'knowledge-cards',
    autoNormalizePastedTables: true,
    /** @type {{ id: string, name: string, description: string, createdAt: string, updatedAt: string }} */
    library: { id: '', name: 'Knowledge Cards', description: '', createdAt: '', updatedAt: '' },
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
    /** @type {CardItem[]} */
    reviewQueue: [],
    reviewIndex: 0,
    reviewRevealed: false,
    imeSnapshot: {
      enabled: true,
      chinese: true,
      scheme: 'zhuyin',
      fullWidth: false,
    },
  };

  /**
   * @param {string} key
   * @param {...(string | number)} args
   * @returns {string}
   */
  function tr(key, ...args) {
    return KCardsI18n ? KCardsI18n.t(state.lang, key, ...args) : key;
  }

  // --- DOM Elements ---
  const el = {
    headerTitle: /** @type {HTMLElement} */ (document.getElementById('header-title')),
    headerExtBadge: /** @type {HTMLElement} */ (document.getElementById('header-ext-badge')),
    btnStorageFolder: /** @type {HTMLButtonElement} */ (document.getElementById('btn-storage-folder')),
    storageFolderLabel: /** @type {HTMLElement} */ (document.getElementById('storage-folder-label')),

    langSwitcher: /** @type {HTMLElement} */ (document.getElementById('lang-switcher')),
    langEnBtn: /** @type {HTMLButtonElement} */ (document.getElementById('lang-en-btn')),
    langZhBtn: /** @type {HTMLButtonElement} */ (document.getElementById('lang-zh-btn')),

    imeEnableToggle: /** @type {HTMLInputElement} */ (document.getElementById('ime-enable-toggle')),
    imeToggleText: /** @type {HTMLElement} */ (document.getElementById('ime-toggle-text')),
    imeSubcontrols: /** @type {HTMLElement} */ (document.getElementById('ime-subcontrols')),
    imeModeBtn: /** @type {HTMLButtonElement} */ (document.getElementById('ime-mode-btn')),
    imeSchemeSrLabel: /** @type {HTMLElement} */ (document.getElementById('ime-scheme-sr-label')),
    imeSchemeSelect: /** @type {HTMLSelectElement} */ (document.getElementById('ime-scheme-select')),
    optSchemeZhuyin: /** @type {HTMLOptionElement} */ (document.getElementById('opt-scheme-zhuyin')),
    optSchemePinyin: /** @type {HTMLOptionElement} */ (document.getElementById('opt-scheme-pinyin')),
    optSchemeCangjie: /** @type {HTMLOptionElement} */ (document.getElementById('opt-scheme-cangjie')),
    imeWidthBtn: /** @type {HTMLButtonElement} */ (document.getElementById('ime-width-btn')),

    btnCopyPath: /** @type {HTMLButtonElement} */ (document.getElementById('btn-copy-path')),
    lblCopyPath: /** @type {HTMLElement} */ (document.getElementById('lbl-copy-path')),
    btnReviewMode: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-mode')),
    lblReviewMode: /** @type {HTMLElement} */ (document.getElementById('lbl-review-mode')),
    btnOpenJson: /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-json')),
    btnDeleteDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-delete-deck')),
    lblDeleteDeck: /** @type {HTMLElement} */ (document.getElementById('lbl-delete-deck')),

    errorBanner: /** @type {HTMLElement} */ (document.getElementById('error-banner')),
    errorBannerText: /** @type {HTMLElement} */ (document.getElementById('error-banner-text')),
    btnFixJson: /** @type {HTMLButtonElement} */ (document.getElementById('btn-fix-json')),

    studioView: /** @type {HTMLElement} */ (document.getElementById('studio-view')),
    leftEditorPane: /** @type {HTMLElement} */ (document.getElementById('left-editor-pane')),
    paneSplitter: /** @type {HTMLElement} */ (document.getElementById('pane-splitter')),

    modePillIndicator: /** @type {HTMLElement} */ (document.getElementById('mode-pill-indicator')),
    editorPaneHeading: /** @type {HTMLElement} */ (document.getElementById('editor-pane-heading')),
    btnSwitchCreate: /** @type {HTMLButtonElement} */ (document.getElementById('btn-switch-create')),
    lblSwitchCreate: /** @type {HTMLElement} */ (document.getElementById('lbl-switch-create')),
    dirtyBadge: /** @type {HTMLElement} */ (document.getElementById('dirty-badge')),
    timestampsBar: /** @type {HTMLElement} */ (document.getElementById('timestamps-bar')),
    createdAtText: /** @type {HTMLElement} */ (document.getElementById('card-created-at')),
    updatedAtText: /** @type {HTMLElement} */ (document.getElementById('card-updated-at')),

    btnResetCreate: /** @type {HTMLButtonElement} */ (document.getElementById('btn-reset-create')),
    btnSaveCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-save-card')),
    btnMoveCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-move-card')),
    btnDeleteCard: /** @type {HTMLButtonElement} */ (document.getElementById('btn-delete-card')),

    cardForm: /** @type {HTMLFormElement} */ (document.getElementById('card-edit-form')),
    lblCardTitleSr: /** @type {HTMLElement} */ (document.getElementById('lbl-card-title-sr')),
    inputTitle: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-title')),
    lblPinStar: /** @type {HTMLElement} */ (document.getElementById('lbl-pin-star')),
    lblTags: /** @type {HTMLElement} */ (document.getElementById('lbl-tags')),
    inputTags: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-tags')),
    lblSource: /** @type {HTMLElement} */ (document.getElementById('lbl-source')),
    inputSource: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-source')),
    btnOpenSource: /** @type {HTMLButtonElement} */ (document.getElementById('btn-open-source')),
    inputPinned: /** @type {HTMLInputElement} */ (document.getElementById('edit-card-pinned')),
    inputContent: /** @type {HTMLTextAreaElement} */ (document.getElementById('edit-card-content')),

    lblWorkbenchTitle: /** @type {HTMLElement} */ (document.getElementById('lbl-workbench-title')),
    btnUndo: /** @type {HTMLButtonElement} */ (document.getElementById('btn-undo')),
    lblUndo: /** @type {HTMLElement} */ (document.getElementById('lbl-undo')),
    btnRedo: /** @type {HTMLButtonElement} */ (document.getElementById('btn-redo')),
    lblRedo: /** @type {HTMLElement} */ (document.getElementById('lbl-redo')),
    btnNormalizeTables: /** @type {HTMLButtonElement} */ (document.getElementById('btn-normalize-tables')),
    lblFixTable: /** @type {HTMLElement} */ (document.getElementById('lbl-fix-table')),

    markdownPreview: /** @type {HTMLElement} */ (document.getElementById('card-markdown-preview')),
    contentWorkspace: /** @type {HTMLElement} */ (document.getElementById('content-workspace')),
    layoutEditBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-edit-btn')),
    layoutSplitBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-split-btn')),
    layoutPreviewBtn: /** @type {HTMLButtonElement} */ (document.getElementById('layout-preview-btn')),

    // Right Pane: Library Overview + Browse & Search
    lblDeckInfoSummary: /** @type {HTMLElement} */ (document.getElementById('lbl-deck-info-summary')),
    infoDeckName: /** @type {HTMLElement} */ (document.getElementById('info-deck-name')),
    infoDeckDesc: /** @type {HTMLElement} */ (document.getElementById('info-deck-desc')),
    lblStatTotal: /** @type {HTMLElement} */ (document.getElementById('lbl-stat-total')),
    infoStatTotal: /** @type {HTMLElement} */ (document.getElementById('info-stat-total')),
    lblStatPinned: /** @type {HTMLElement} */ (document.getElementById('lbl-stat-pinned')),
    infoStatPinned: /** @type {HTMLElement} */ (document.getElementById('info-stat-pinned')),
    lblStatTags: /** @type {HTMLElement} */ (document.getElementById('lbl-stat-tags')),
    infoStatTags: /** @type {HTMLElement} */ (document.getElementById('info-stat-tags')),
    lblMetaPath: /** @type {HTMLElement} */ (document.getElementById('lbl-meta-path')),
    infoDeckPath: /** @type {HTMLElement} */ (document.getElementById('info-deck-path')),
    lblMetaCreated: /** @type {HTMLElement} */ (document.getElementById('lbl-meta-created')),
    infoDeckCreated: /** @type {HTMLElement} */ (document.getElementById('info-deck-created')),
    lblMetaUpdated: /** @type {HTMLElement} */ (document.getElementById('lbl-meta-updated')),
    infoDeckUpdated: /** @type {HTMLElement} */ (document.getElementById('info-deck-updated')),
    btnEditDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-edit-deck')),
    btnMoveDeck: /** @type {HTMLButtonElement} */ (document.getElementById('btn-move-deck')),

    lblBrowserHeading: /** @type {HTMLElement} */ (document.getElementById('lbl-browser-heading')),
    cardsCountBadge: /** @type {HTMLElement} */ (document.getElementById('cards-count-badge')),
    viewCompactBtn: /** @type {HTMLButtonElement} */ (document.getElementById('view-compact-btn')),
    viewExpandedBtn: /** @type {HTMLButtonElement} */ (document.getElementById('view-expanded-btn')),
    searchInput: /** @type {HTMLInputElement} */ (document.getElementById('card-search-input')),
    tagFilterSelect: /** @type {HTMLSelectElement} */ (document.getElementById('tag-filter-select')),
    sortSelect: /** @type {HTMLSelectElement} */ (document.getElementById('sort-select')),
    optSortUpdated: /** @type {HTMLOptionElement} */ (document.getElementById('opt-sort-updated')),
    optSortCreated: /** @type {HTMLOptionElement} */ (document.getElementById('opt-sort-created')),
    optSortTitle: /** @type {HTMLOptionElement} */ (document.getElementById('opt-sort-title')),
    cardList: /** @type {HTMLUListElement} */ (document.getElementById('card-list')),

    // Dialogs
    editDeckDialog: /** @type {HTMLDialogElement} */ (document.getElementById('edit-deck-dialog')),
    editDeckDialogTitle: /** @type {HTMLElement} */ (document.getElementById('edit-deck-dialog-title')),
    editDeckForm: /** @type {HTMLFormElement} */ (document.getElementById('edit-deck-form')),
    lblDeckNameInput: /** @type {HTMLElement} */ (document.getElementById('lbl-deck-name-input')),
    deckNameInput: /** @type {HTMLInputElement} */ (document.getElementById('deck-name-input')),
    lblDeckDescInput: /** @type {HTMLElement} */ (document.getElementById('lbl-deck-desc-input')),
    deckDescInput: /** @type {HTMLTextAreaElement} */ (document.getElementById('deck-desc-input')),
    btnEditDeckCancel: /** @type {HTMLButtonElement} */ (document.getElementById('btn-edit-deck-cancel')),
    btnEditDeckSave: /** @type {HTMLButtonElement} */ (document.getElementById('btn-edit-deck-save')),

    moveCardDialog: /** @type {HTMLDialogElement} */ (document.getElementById('move-card-dialog')),
    moveCardDialogTitle: /** @type {HTMLElement} */ (document.getElementById('move-card-dialog-title')),
    moveCardForm: /** @type {HTMLFormElement} */ (document.getElementById('move-card-form')),
    lblMoveTarget: /** @type {HTMLElement} */ (document.getElementById('lbl-move-target')),
    moveTargetSelect: /** @type {HTMLSelectElement} */ (document.getElementById('move-target-select')),
    newTargetDeckGroup: /** @type {HTMLElement} */ (document.getElementById('new-target-deck-group')),
    lblNewTargetName: /** @type {HTMLElement} */ (document.getElementById('lbl-new-target-name')),
    newTargetDeckName: /** @type {HTMLInputElement} */ (document.getElementById('new-target-deck-name')),
    lblNewTargetHint: /** @type {HTMLElement} */ (document.getElementById('lbl-new-target-hint')),
    btnMoveCardCancel: /** @type {HTMLButtonElement} */ (document.getElementById('btn-move-card-cancel')),
    btnMoveCardConfirm: /** @type {HTMLButtonElement} */ (document.getElementById('btn-move-card-confirm')),

    confirmDeleteDialog: /** @type {HTMLDialogElement} */ (document.getElementById('confirm-delete-dialog')),
    confirmDeleteTitle: /** @type {HTMLElement} */ (document.getElementById('confirm-delete-title')),
    confirmDeleteDesc: /** @type {HTMLElement} */ (document.getElementById('confirm-delete-desc')),
    btnConfirmCancel: /** @type {HTMLButtonElement} */ (document.getElementById('btn-confirm-cancel')),
    btnConfirmDelete: /** @type {HTMLButtonElement} */ (document.getElementById('btn-confirm-delete')),

    reviewDialog: /** @type {HTMLDialogElement} */ (document.getElementById('review-dialog')),
    reviewDialogTitle: /** @type {HTMLElement} */ (document.getElementById('review-dialog-title')),
    reviewProgressText: /** @type {HTMLElement} */ (document.getElementById('review-progress-text')),
    reviewCardTitle: /** @type {HTMLElement} */ (document.getElementById('review-card-title')),
    reviewCardTags: /** @type {HTMLElement} */ (document.getElementById('review-card-tags')),
    reviewAnswerPlaceholder: /** @type {HTMLElement} */ (document.getElementById('review-answer-placeholder')),
    lblReviewPrompt: /** @type {HTMLElement} */ (document.getElementById('lbl-review-prompt')),
    reviewCardAnswer: /** @type {HTMLElement} */ (document.getElementById('review-card-answer')),
    btnReviewPrev: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-prev')),
    btnReviewFlip: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-flip')),
    btnReviewNext: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-next')),
    btnReviewEdit: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-edit')),
    btnReviewClose: /** @type {HTMLButtonElement} */ (document.getElementById('btn-review-close')),

    toastStatus: /** @type {HTMLElement} */ (document.getElementById('toast-status')),
  };

  /** @type {{ kind: 'card' | 'deck', cardId?: string } | null} */
  let pendingDeleteTarget = null;
  /** @type {number | undefined} */
  let toastTimer;
  /** @type {HTMLInputElement | HTMLTextAreaElement} */
  let lastFocusedEditorField = el.inputContent;

  for (const field of [el.inputTitle, el.inputTags, el.inputSource, el.inputContent]) {
    field.addEventListener('focus', () => {
      lastFocusedEditorField = field;
    });
  }

  // --- Language Application (Real-time EN <-> 中文 switch without losing typing) ---
  function renderImeControls() {
    const snap = state.imeSnapshot;
    el.imeEnableToggle.checked = snap.enabled;
    el.imeSubcontrols.hidden = !snap.enabled;
    el.imeModeBtn.textContent = snap.chinese ? tr('imeModeZh') : tr('imeModeEn');
    el.imeModeBtn.classList.toggle('ime-mode-active', snap.chinese);
    if (el.imeSchemeSelect.value !== snap.scheme) {
      el.imeSchemeSelect.value = snap.scheme;
    }
    el.imeWidthBtn.textContent = snap.fullWidth ? tr('imeWidthFull') : tr('imeWidthHalf');
  }

  function applyLanguageToDom() {
    const isZh = state.lang === 'zh-TW';
    document.documentElement.lang = isZh ? 'zh-Hant' : 'en';
    document.documentElement.dataset.uiLang = state.lang;

    el.langEnBtn.setAttribute('aria-pressed', String(!isZh));
    el.langZhBtn.setAttribute('aria-pressed', String(isZh));
    el.langSwitcher.setAttribute('aria-label', tr('langSwitchAria'));

    el.btnStorageFolder.setAttribute('aria-label', tr('folderTooltip'));
    el.imeToggleText.textContent = tr('imeToggleLabel');
    el.imeModeBtn.setAttribute('aria-label', tr('imeModeAria'));
    el.imeSchemeSrLabel.textContent = tr('imeSchemeAria');
    el.optSchemeZhuyin.textContent = tr('imeSchemeZhuyin');
    el.optSchemePinyin.textContent = tr('imeSchemePinyin');
    el.optSchemeCangjie.textContent = tr('imeSchemeCangjie');
    el.imeWidthBtn.setAttribute('aria-label', tr('imeWidthAria'));
    renderImeControls();

    el.lblCopyPath.textContent = tr('copyPathBtn');
    el.lblReviewMode.textContent = tr('reviewBtn');
    el.btnOpenJson.textContent = tr('jsonBtn');
    el.lblDeleteDeck.textContent = tr('deleteDeckBtn');
    el.btnFixJson.textContent = tr('fixJsonBtn');

    // Left Editor labels
    const isEdit = state.editorMode === 'edit';
    el.modePillIndicator.textContent = isEdit ? tr('modePillEdit') : tr('modePillCreate');
    el.editorPaneHeading.textContent = isEdit ? tr('headingEdit') : tr('headingCreate');
    el.lblSwitchCreate.textContent = tr('switchCreateBtn');
    el.dirtyBadge.textContent = tr('dirtyBadge');
    el.btnResetCreate.textContent = tr('resetBtn');
    el.btnMoveCard.textContent = tr('moveCardBtn');
    el.btnDeleteCard.textContent = tr('deleteCardBtn');
    el.btnSaveCard.textContent = isEdit ? tr('saveEditBtn') : tr('saveCreateBtn');

    const activeCard = getSelectedCard();
    if (isEdit && activeCard) {
      el.createdAtText.textContent = `${tr('createdPrefix')}${formatDateTime(activeCard.createdAt)}`;
      el.updatedAtText.textContent = `${tr('updatedPrefix')}${formatDateTime(activeCard.updatedAt)}`;
    }

    el.lblCardTitleSr.textContent = tr('titleLabel');
    el.inputTitle.placeholder = tr('titlePlaceholder');
    el.lblPinStar.textContent = tr('pinLabel');
    el.lblTags.textContent = tr('tagsLabel');
    el.inputTags.placeholder = tr('tagsPlaceholder');
    el.lblSource.textContent = tr('sourceLabel');
    el.inputSource.placeholder = tr('sourcePlaceholder');
    el.btnOpenSource.textContent = tr('jumpBtn');

    el.lblWorkbenchTitle.textContent = tr('workbenchTitle');
    el.btnUndo.setAttribute('aria-label', tr('undoAria'));
    el.lblUndo.textContent = tr('undoBtn');
    el.btnRedo.setAttribute('aria-label', tr('redoAria'));
    el.lblRedo.textContent = tr('redoBtn');
    el.lblFixTable.textContent = tr('fixTableBtn');
    el.layoutEditBtn.textContent = tr('layoutEdit');
    el.layoutSplitBtn.textContent = tr('layoutSplit');
    el.layoutPreviewBtn.textContent = tr('layoutPreview');
    el.inputContent.placeholder = tr('contentPlaceholder');

    el.paneSplitter.setAttribute('aria-label', tr('splitterAria'));

    // Right Browser & Deck Info
    el.lblDeckInfoSummary.textContent = tr('deckInfoSummary');
    el.btnEditDeck.textContent = tr('editShortBtn');
    el.btnMoveDeck.textContent = tr('moveShortBtn');
    el.lblStatTotal.textContent = tr('statTotal');
    el.lblStatPinned.textContent = tr('statPinned');
    el.lblStatTags.textContent = tr('statTags');
    el.lblMetaPath.textContent = tr('metaPath');
    el.lblMetaCreated.textContent = tr('metaCreated');
    el.lblMetaUpdated.textContent = tr('metaUpdated');

    el.lblBrowserHeading.textContent = tr('browserHeading');
    el.viewCompactBtn.textContent = tr('viewCompact');
    el.viewExpandedBtn.textContent = tr('viewExpanded');
    el.searchInput.placeholder = tr('searchPlaceholder');
    el.optSortUpdated.textContent = tr('sortUpdated');
    el.optSortCreated.textContent = tr('sortCreated');
    el.optSortTitle.textContent = tr('sortTitle');

    // Dialogs
    el.editDeckDialogTitle.textContent = tr('editDeckDialogTitle');
    el.lblDeckNameInput.textContent = tr('deckNameLabel');
    el.lblDeckDescInput.textContent = tr('deckDescLabel');
    el.deckDescInput.placeholder = tr('deckDescPlaceholder');
    el.btnEditDeckCancel.textContent = tr('cancelBtn');
    el.btnEditDeckSave.textContent = tr('saveDeckBtn');

    el.moveCardDialogTitle.textContent = tr('moveCardDialogTitle');
    el.lblMoveTarget.textContent = tr('moveTargetLabel');
    el.lblNewTargetName.textContent = tr('newTargetNameLabel');
    el.newTargetDeckName.placeholder = tr('newTargetNamePlaceholder');
    el.lblNewTargetHint.textContent = tr('newTargetNameHint');
    el.btnMoveCardCancel.textContent = tr('cancelBtn');
    el.btnMoveCardConfirm.textContent = tr('confirmMoveBtn');

    el.btnConfirmCancel.textContent = tr('cancelBtn');
    el.btnConfirmDelete.textContent = tr('confirmDeleteBtn');

    el.reviewDialogTitle.textContent = tr('reviewDialogTitle');
    el.lblReviewPrompt.textContent = tr('reviewPrompt');
    el.btnReviewPrev.textContent = tr('reviewPrevBtn');
    el.btnReviewNext.textContent = tr('reviewNextBtn');
    el.btnReviewEdit.textContent = tr('reviewLoadEditBtn');
    el.btnReviewClose.textContent = tr('reviewCloseBtn');

    renderHeaderAndDeckInfo();
    renderTagFilterOptions();
    renderCardList();
    if (state.editorLayout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, el.inputContent.value);
    }
  }

  /**
   * @param {'en' | 'zh-TW'} nextLang
   */
  function switchLanguage(nextLang) {
    if (state.lang === nextLang) return;
    state.lang = nextLang;
    applyLanguageToDom();
    vscode.postMessage({ type: 'setUiLanguage', language: nextLang });
  }

  el.langEnBtn.addEventListener('click', () => switchLanguage('en'));
  el.langZhBtn.addEventListener('click', () => switchLanguage('zh-TW'));

  // --- 3:1 Draggable Splitter ---
  /**
   * @param {number} pct
   * @param {boolean} [persist]
   */
  function applySplitRatio(pct, persist = true) {
    const clamped = Math.max(MIN_LEFT_PCT, Math.min(MAX_LEFT_PCT, Number(pct.toFixed(2))));
    state.leftPct = clamped;
    el.studioView.style.setProperty('--left-pct', String(clamped));
    el.paneSplitter.setAttribute('aria-valuenow', String(Math.round(clamped)));
    if (persist) {
      vscode.setState({ ...(vscode.getState() || {}), leftPct: clamped });
    }
  }

  applySplitRatio(state.leftPct, false);

  el.paneSplitter.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    el.paneSplitter.setPointerCapture(e.pointerId);
    el.paneSplitter.classList.add('is-dragging');
    document.body.classList.add('is-resizing-panes');

    const onMove = (/** @type {PointerEvent} */ ev) => {
      const rect = el.studioView.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      applySplitRatio(pct, false);
    };

    const onEnd = (/** @type {PointerEvent} */ ev) => {
      el.paneSplitter.removeEventListener('pointermove', onMove);
      el.paneSplitter.removeEventListener('pointerup', onEnd);
      el.paneSplitter.removeEventListener('pointercancel', onEnd);
      try {
        el.paneSplitter.releasePointerCapture(ev.pointerId);
      } catch {
        // Ignore already released
      }
      el.paneSplitter.classList.remove('is-dragging');
      document.body.classList.remove('is-resizing-panes');
      applySplitRatio(state.leftPct, true);
    };

    el.paneSplitter.addEventListener('pointermove', onMove);
    el.paneSplitter.addEventListener('pointerup', onEnd);
    el.paneSplitter.addEventListener('pointercancel', onEnd);
  });

  el.paneSplitter.addEventListener('dblclick', () => {
    applySplitRatio(DEFAULT_LEFT_PCT, true);
    showToast(tr('toastResetRatio'));
  });

  el.paneSplitter.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 5 : 2;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      applySplitRatio(state.leftPct - step, true);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      applySplitRatio(state.leftPct + step, true);
    } else if (e.key === 'Enter' || e.key === 'Home') {
      e.preventDefault();
      applySplitRatio(DEFAULT_LEFT_PCT, true);
      showToast(tr('toastResetRatio'));
    }
  });

  // --- Offline Chinese IME & Ctrl+Z / Ctrl+Y History ---
  const ime = typeof createKnowledgeCardsIme === 'function'
    ? createKnowledgeCardsIme({
        postMessage: (/** @type {any} */ msg) => vscode.postMessage(msg),
        onStateChange: (/** @type {{ enabled: boolean, chinese: boolean, scheme: string, fullWidth: boolean }} */ snap) => {
          state.imeSnapshot = snap;
          renderImeControls();
        },
        onHistoryStateChange: (/** @type {{ canUndo: boolean, canRedo: boolean }} */ h) => {
          el.btnUndo.disabled = !h.canUndo;
          el.btnRedo.disabled = !h.canRedo;
        },
      })
    : null;

  if (ime) {
    ime.start();
  }

  el.imeEnableToggle.addEventListener('change', () => {
    if (ime) {
      ime.setEnabled(el.imeEnableToggle.checked, true);
      showToast(el.imeEnableToggle.checked ? tr('imeEnabledToast') : tr('imeDisabledToast'));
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

  el.btnUndo.addEventListener('click', () => {
    if (!ime) return;
    lastFocusedEditorField.focus();
    ime.undo(lastFocusedEditorField);
  });

  el.btnRedo.addEventListener('click', () => {
    if (!ime) return;
    lastFocusedEditorField.focus();
    ime.redo(lastFocusedEditorField);
  });

  function resetAllEditorHistories() {
    if (!ime) return;
    for (const f of [el.inputTitle, el.inputTags, el.inputSource, el.inputContent]) {
      ime.resetFieldHistory(f);
    }
  }

  // --- Helper Functions ---

  /**
   * @param {string} iso
   * @returns {string}
   */
  function formatDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const locale = state.lang === 'zh-TW' ? 'zh-TW' : 'en-US';
    return d.toLocaleString(locale, {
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
    if (diffSec >= 0 && diffSec < 60) return tr('justNow');
    if (diffSec >= 60 && diffSec < 3600) return tr('minsAgo', Math.floor(diffSec / 60));
    if (diffSec >= 3600 && diffSec < 86400) return tr('hoursAgo', Math.floor(diffSec / 3600));
    const locale = state.lang === 'zh-TW' ? 'zh-TW' : 'en-US';
    return d.toLocaleDateString(locale, { month: '2-digit', day: '2-digit' });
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
   * @param {'compact' | 'expanded'} mode
   */
  function setBrowserView(mode) {
    state.browserView = mode;
    el.viewCompactBtn.setAttribute('aria-pressed', String(mode === 'compact'));
    el.viewExpandedBtn.setAttribute('aria-pressed', String(mode === 'expanded'));
    renderCardList();
  }

  /**
   * @param {{ focusTitle?: boolean }} [opts]
   */
  function enterCreateMode(opts = {}) {
    if (state.editorMode === 'edit' && state.isDirty && getSelectedCard()) {
      submitEditorForm();
    }
    state.editorMode = 'create';
    state.selectedCardId = null;

    el.leftEditorPane.dataset.mode = 'create';
    el.modePillIndicator.dataset.mode = 'create';
    el.modePillIndicator.textContent = tr('modePillCreate');
    el.editorPaneHeading.textContent = tr('headingCreate');
    el.timestampsBar.hidden = true;
    el.btnSwitchCreate.hidden = true;
    el.btnResetCreate.hidden = false;
    el.btnMoveCard.hidden = true;
    el.btnDeleteCard.hidden = true;
    el.btnSaveCard.textContent = tr('saveCreateBtn');

    el.cardForm.reset();
    el.inputTitle.setCustomValidity('');
    updateSourceJumpVisibility();
    setDirty(false);
    resetAllEditorHistories();

    if (state.editorLayout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, '');
    }
    renderCardList();
    if (opts.focusTitle) {
      el.inputTitle.focus();
    }
  }

  /**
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
      el.createdAtText.textContent = `${tr('createdPrefix')}${formatDateTime(card.createdAt)}`;
      el.updatedAtText.textContent = `${tr('updatedPrefix')}${formatDateTime(card.updatedAt)}`;
      renderCardList();
      return;
    }

    state.editorMode = 'edit';
    state.selectedCardId = card.id;

    el.leftEditorPane.dataset.mode = 'edit';
    el.modePillIndicator.dataset.mode = 'edit';
    el.modePillIndicator.textContent = tr('modePillEdit');
    el.editorPaneHeading.textContent = tr('headingEdit');
    el.timestampsBar.hidden = false;
    el.createdAtText.textContent = `${tr('createdPrefix')}${formatDateTime(card.createdAt)}`;
    el.updatedAtText.textContent = `${tr('updatedPrefix')}${formatDateTime(card.updatedAt)}`;

    el.btnSwitchCreate.hidden = false;
    el.btnResetCreate.hidden = true;
    el.btnMoveCard.hidden = false;
    el.btnDeleteCard.hidden = false;
    el.btnSaveCard.textContent = tr('saveEditBtn');

    el.inputTitle.value = card.title;
    el.inputTitle.setCustomValidity('');
    el.inputTags.value = card.tags.join(', ');
    el.inputSource.value = card.source || '';
    el.inputPinned.checked = Boolean(card.pinned);
    el.inputContent.value = card.content;
    updateSourceJumpVisibility();
    setDirty(false);
    resetAllEditorHistories();

    if (state.editorLayout !== 'edit') {
      renderMarkdownToDom(el.markdownPreview, card.content);
    }
    renderCardList();
  }

  function renderHeaderAndDeckInfo() {
    const libName = state.library.name || tr('untitledDeck');
    el.headerTitle.textContent = libName;
    el.headerExtBadge.textContent = '.kcards';
    el.storageFolderLabel.textContent = state.storageDisplayPath || 'knowledge-cards';

    el.errorBanner.hidden = !state.parseError;
    if (state.parseError) {
      el.errorBannerText.textContent = state.parseError;
    }

    el.infoDeckName.textContent = libName;
    el.infoDeckDesc.textContent = state.library.description
      ? state.library.description
      : tr('deckInfoNoDesc');

    const pinnedCount = state.cards.filter((c) => c.pinned).length;
    /** @type {Set<string>} */
    const uniqueTags = new Set();
    state.cards.forEach((c) => c.tags.forEach((t) => uniqueTags.add(t.toLowerCase())));

    el.infoStatTotal.textContent = String(state.cards.length);
    el.infoStatPinned.textContent = String(pinnedCount);
    el.infoStatTags.textContent = String(uniqueTags.size);

    const fullDisplayPath = state.relativePath
      ? `${state.storageDisplayPath || 'knowledge-cards'}/${state.relativePath}`.replace(/\/+/g, '/')
      : (state.storageDisplayPath || '—');
    el.infoDeckPath.textContent = fullDisplayPath;
    el.infoDeckPath.title = fullDisplayPath;
    el.infoDeckCreated.textContent = formatDateTime(state.library.createdAt);
    el.infoDeckUpdated.textContent = formatDateTime(state.library.updatedAt);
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
    allOpt.textContent = tr('allTagsOption');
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
        ? tr('emptyDeckHint')
        : tr('noFilterMatchHint');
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
        h3.textContent = `${card.pinned ? '★ ' : ''}${card.title || tr('untitledCard')}`;
        head.appendChild(h3);

        const actions = document.createElement('div');
        actions.className = 'header-controls';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn btn-sm btn-ghost';
        editBtn.textContent = tr('editShortBtn');
        editBtn.addEventListener('click', () => {
          if (state.editorMode === 'edit' && state.isDirty) submitEditorForm();
          enterEditMode(card.id);
        });

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-sm btn-ghost';
        copyBtn.textContent = tr('copyShortBtn');
        copyBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(`# ${card.title}\n\n${card.content}`).then(() => {
            showToast(tr('copiedCardToast', card.title));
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
        timeInfo.textContent = `${tr('updatedPrefix')}${formatDateTime(card.updatedAt)}`;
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
      titleSpan.textContent = card.title || tr('untitledCard');
      titleRow.appendChild(titleSpan);

      if (card.pinned) {
        const star = document.createElement('span');
        star.className = 'pin-mark';
        star.setAttribute('aria-label', tr('pinLabel'));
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
      timeSpan.textContent = formatShortDate(card.updatedAt);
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
      el.inputTitle.setCustomValidity(tr('titleRequiredMsg'));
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
   * @param {HTMLTextAreaElement} textarea
   * @returns {boolean}
   */
  function isCursorInsideCodeFence(textarea) {
    const before = textarea.value.slice(0, textarea.selectionStart ?? 0);
    const fences = before.match(/^\s*```/gm);
    return Boolean(fences && fences.length % 2 === 1);
  }

  /**
   * @param {HTMLTextAreaElement} textarea
   * @param {string} text
   * @param {string} [tag]
   */
  function insertUndoableText(textarea, text, tag = 'table') {
    if (ime) {
      ime.insertUndoableFieldText(textarea, text, tag);
      return;
    }
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? start;
    textarea.setRangeText(text, start, end, 'end');
    textarea.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }

  // --- Table Paste & Manual Repair ---
  el.inputContent.addEventListener('paste', (e) => {
    if (!state.autoNormalizePastedTables || !TableNormalizer) return;
    if (isCursorInsideCodeFence(el.inputContent)) return;

    const clip = e.clipboardData;
    if (!clip) return;

    const htmlData = clip.getData('text/html');
    const plainData = clip.getData('text/plain');

    const fromHtml = htmlData ? TableNormalizer.convertClipboardHtmlTable(htmlData) : null;
    if (fromHtml) {
      e.preventDefault();
      insertUndoableText(el.inputContent, fromHtml, 'table');
      showToast(tr('webTableConvertedToast'));
      return;
    }

    if (plainData) {
      const res = TableNormalizer.normalizeTablesInText(plainData);
      if (res.changed) {
        e.preventDefault();
        insertUndoableText(el.inputContent, res.text, 'table');
        showToast(tr('cliTableConvertedToast'));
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
      showToast(tr('noTableToFixToast'));
      return;
    }

    if (!hasSelection) {
      el.inputContent.setSelectionRange(0, el.inputContent.value.length);
    }
    insertUndoableText(el.inputContent, res.text, 'table');
    showToast(tr('tableAlignedToast'));
  });

  // --- Flashcard Review Mode ---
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
    el.btnReviewFlip.textContent = state.reviewRevealed ? tr('reviewHideBtn') : tr('reviewShowBtn');
    el.btnReviewPrev.disabled = idx === 0;
    el.btnReviewNext.disabled = idx === total - 1;

    if (state.reviewRevealed) {
      renderMarkdownToDom(el.reviewCardAnswer, card.content);
    }
  }

  el.btnReviewMode.addEventListener('click', () => {
    const queue = getFilteredSortedCards();
    if (queue.length === 0) {
      showToast(tr('noReviewCardsToast'));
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

  // --- Standard Event Listeners ---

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
    resetAllEditorHistories();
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
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
      e.preventDefault();
      submitEditorForm();
    }
  });

  // Edit Deck Info Dialog
  el.btnEditDeck.addEventListener('click', () => {
    el.deckNameInput.value = state.library.name;
    el.deckDescInput.value = state.library.description || '';
    el.deckNameInput.setCustomValidity('');
    if (ime) {
      ime.resetFieldHistory(el.deckNameInput);
      ime.resetFieldHistory(el.deckDescInput);
    }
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
      el.deckNameInput.setCustomValidity(tr('deckNameRequiredMsg'));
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

  // Delete Confirmation Dialog
  el.btnDeleteDeck.addEventListener('click', () => {
    pendingDeleteTarget = { kind: 'deck' };
    el.confirmDeleteTitle.textContent = tr('confirmDeleteDeckTitle');
    el.confirmDeleteDesc.textContent = tr(
      'confirmDeleteDeckDesc',
      state.library.name,
      state.relativePath,
      state.cards.length,
    );
    el.confirmDeleteDialog.returnValue = '';
    el.confirmDeleteDialog.showModal();
  });

  el.btnDeleteCard.addEventListener('click', () => {
    const card = getSelectedCard();
    if (!card) return;
    pendingDeleteTarget = { kind: 'card', cardId: card.id };
    el.confirmDeleteTitle.textContent = tr('confirmDeleteCardTitle');
    el.confirmDeleteDesc.textContent = tr('confirmDeleteCardDesc', card.title);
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

  // Move Card Dialog
  el.btnMoveCard.addEventListener('click', () => {
    const card = getSelectedCard();
    if (!card) return;

    el.moveTargetSelect.replaceChildren();
    const otherDecks = state.workspaceDecks.filter((d) => d.uri !== state.deckUri);

    for (const d of otherDecks) {
      const opt = document.createElement('option');
      opt.value = d.uri;
      opt.textContent = `${d.name} (${tr('cardsCountUnit', d.cardCount)} · ${d.relativePath})`;
      el.moveTargetSelect.appendChild(opt);
    }

    const createNewOpt = document.createElement('option');
    createNewOpt.value = '__CREATE_NEW__';
    createNewOpt.textContent = tr('createNewTargetOpt');
    el.moveTargetSelect.appendChild(createNewOpt);

    const isCreatingNew = el.moveTargetSelect.value === '__CREATE_NEW__';
    el.newTargetDeckGroup.hidden = !isCreatingNew;
    el.newTargetDeckName.value = '';
    el.newTargetDeckName.setCustomValidity('');
    if (ime) ime.resetFieldHistory(el.newTargetDeckName);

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
        el.newTargetDeckName.setCustomValidity(tr('deckNameRequiredMsg'));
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

  // --- Receive Extension Host Messages ---
  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;

    switch (msg.type) {
      case 'syncDeck': {
        if (msg.uiLanguage && KCardsI18n) {
          state.lang = KCardsI18n.normalizeLang(msg.uiLanguage);
        }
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

        applyLanguageToDom();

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

      case 'uiLanguageChanged': {
        if (msg.language && KCardsI18n) {
          state.lang = KCardsI18n.normalizeLang(msg.language);
          applyLanguageToDom();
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
  applyLanguageToDom();
  enterCreateMode();
  vscode.postMessage({ type: 'ready' });
})();
