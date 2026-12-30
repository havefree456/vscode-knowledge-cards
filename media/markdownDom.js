// @ts-check
'use strict';

(function initMarkdownDom() {
  // @ts-ignore
  const TableNormalizer = typeof window !== 'undefined' ? window.TableNormalizer : null;
  // @ts-ignore
  const KCardsI18n = typeof window !== 'undefined' ? window.KCardsI18n : null;

  function currentLang() {
    return (typeof document !== 'undefined' && document.documentElement.lang) || 'en';
  }

  /**
   * @param {string} key
   * @param {string} fallback
   */
  function tr(key, fallback) {
    return KCardsI18n ? KCardsI18n.t(currentLang(), key) : fallback;
  }

  /**
   * 將單行文字內的粗體、斜體、行內程式碼與 <br> 換行轉為安全的 DOM 節點
   * @param {HTMLElement} parent
   * @param {string} text
   */
  function appendInlineMarkdown(parent, text) {
    if (!text) return;
    const normalized = text.replace(/\\\|/g, '|');
    const segments = normalized.split(/<br\s*\/?>/i);

    segments.forEach((seg, segIdx) => {
      if (segIdx > 0) {
        parent.appendChild(document.createElement('br'));
      }
      const tokenRegex = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;
      let lastIndex = 0;
      let match;

      while ((match = tokenRegex.exec(seg)) !== null) {
        if (match.index > lastIndex) {
          parent.appendChild(document.createTextNode(seg.slice(lastIndex, match.index)));
        }
        const token = match[0];
        if (token.startsWith('`') && token.endsWith('`')) {
          const code = document.createElement('code');
          code.textContent = token.slice(1, -1);
          parent.appendChild(code);
        } else if (token.startsWith('**') && token.endsWith('**')) {
          const strong = document.createElement('strong');
          appendInlineMarkdown(strong, token.slice(2, -2));
          parent.appendChild(strong);
        } else if (token.startsWith('*') && token.endsWith('*')) {
          const em = document.createElement('em');
          appendInlineMarkdown(em, token.slice(1, -1));
          parent.appendChild(em);
        } else {
          parent.appendChild(document.createTextNode(token));
        }
        lastIndex = tokenRegex.lastIndex;
      }

      if (lastIndex < seg.length) {
        parent.appendChild(document.createTextNode(seg.slice(lastIndex)));
      }
    });
  }

  /**
   * @param {string[][]} rows
   * @param {Array<'left' | 'center' | 'right'>} aligns
   * @returns {HTMLElement}
   */
  function buildTableElement(rows, aligns) {
    const colCount = Math.max(...rows.map((r) => r.length));
    const wrap = document.createElement('div');
    wrap.className = 'md-table-wrap';
    wrap.tabIndex = 0;
    wrap.setAttribute('role', 'region');
    wrap.setAttribute('aria-label', tr('tableRegionAria', 'Data table'));

    const table = document.createElement('table');
    table.className = 'md-table';

    const thead = document.createElement('thead');
    const headTr = document.createElement('tr');
    for (let c = 0; c < colCount; c++) {
      const th = document.createElement('th');
      th.dataset.align = aligns[c] || 'left';
      appendInlineMarkdown(th, rows[0]?.[c] ?? '');
      headTr.appendChild(th);
    }
    thead.appendChild(headTr);
    table.appendChild(thead);

    if (rows.length > 1) {
      const tbody = document.createElement('tbody');
      for (let r = 1; r < rows.length; r++) {
        const trEl = document.createElement('tr');
        for (let c = 0; c < colCount; c++) {
          const td = document.createElement('td');
          td.dataset.align = aligns[c] || 'left';
          appendInlineMarkdown(td, rows[r]?.[c] ?? '');
          trEl.appendChild(td);
        }
        tbody.appendChild(trEl);
      }
      table.appendChild(tbody);
    }

    wrap.appendChild(table);
    return wrap;
  }

  /**
   * 將 Markdown 純文字安全渲染為語意化 DOM 節點樹
   * @param {HTMLElement} container
   * @param {string} markdown
   */
  function renderMarkdownToDom(container, markdown) {
    container.replaceChildren();
    let raw = typeof markdown === 'string' ? markdown.replace(/\r\n/g, '\n') : '';
    if (!raw.trim()) {
      const empty = document.createElement('p');
      empty.className = 'md-empty';
      empty.textContent = tr('emptyMarkdown', '(No content yet)');
      container.appendChild(empty);
      return;
    }

    if (TableNormalizer && typeof TableNormalizer.normalizeTablesInText === 'function') {
      raw = TableNormalizer.normalizeTablesInText(raw).text;
    }

    /** @type {(s: string) => string[]} */
    const splitPipe = TableNormalizer?.splitGfmPipeRow || ((/** @type {string} */ s) => s.replace(/^\||\|$/g, '').split('|').map((x) => x.trim()));
    /** @type {(s: string) => Array<'left' | 'center' | 'right'> | null} */
    const parseDelim = TableNormalizer?.parseGfmDelimiterRow || ((/** @type {string} */ s) => {
      if (!s.includes('|') || !s.includes('-')) return null;
      const cells = splitPipe(s);
      return cells.every((/** @type {string} */ c) => /^:?-{1,}:?$/.test(c))
        ? cells.map((/** @type {string} */ c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : (c.endsWith(':') ? 'right' : 'left')))
        : null;
    });

    const lines = raw.split('\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      const fenceMatch = line.match(/^```(\S*)\s*$/);
      if (fenceMatch) {
        const lang = fenceMatch[1] || '';
        /** @type {string[]} */
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;

        const codeWrap = document.createElement('div');
        codeWrap.className = 'md-code-block';
        if (lang) {
          const langBar = document.createElement('div');
          langBar.className = 'md-code-header';
          langBar.textContent = lang.toUpperCase();
          codeWrap.appendChild(langBar);
        }

        const pre = document.createElement('pre');
        pre.tabIndex = 0;
        pre.setAttribute('role', 'region');
        const baseCodeAria = tr('codeRegionAria', 'Code block');
        pre.setAttribute('aria-label', lang ? `${lang} ${baseCodeAria}` : baseCodeAria);

        const code = document.createElement('code');
        if (lang) {
          code.dataset.lang = lang;
        }
        code.textContent = codeLines.join('\n');
        pre.appendChild(code);
        codeWrap.appendChild(pre);
        container.appendChild(codeWrap);
        continue;
      }

      if (!line.trim()) {
        i += 1;
        continue;
      }

      if (/^---+\s*$/.test(line.trim())) {
        container.appendChild(document.createElement('hr'));
        i += 1;
        continue;
      }

      if (
        i + 1 < lines.length &&
        line.includes('|') &&
        parseDelim(lines[i + 1]) !== null
      ) {
        const aligns = parseDelim(lines[i + 1]) || [];
        const tableRows = [splitPipe(line)];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !/^```/.test(lines[i])) {
          tableRows.push(splitPipe(lines[i]));
          i += 1;
        }
        container.appendChild(buildTableElement(tableRows, aligns));
        continue;
      }

      const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
      if (headingMatch) {
        const level = Math.min(4, Math.max(2, headingMatch[1].length + 1));
        const h = document.createElement(`h${level}`);
        appendInlineMarkdown(h, headingMatch[2].trim());
        container.appendChild(h);
        i += 1;
        continue;
      }

      if (/^>\s?/.test(line)) {
        const bq = document.createElement('blockquote');
        /** @type {string[]} */
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        const p = document.createElement('p');
        appendInlineMarkdown(p, quoteLines.join(' '));
        bq.appendChild(p);
        container.appendChild(bq);
        continue;
      }

      if (/^\s*[-*]\s+/.test(line)) {
        const ul = document.createElement('ul');
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].replace(/^\s*[-*]\s+/, ''));
          ul.appendChild(li);
          i += 1;
        }
        container.appendChild(ul);
        continue;
      }

      if (/^\s*\d+\.\s+/.test(line)) {
        const ol = document.createElement('ol');
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].replace(/^\s*\d+\.\s+/, ''));
          ol.appendChild(li);
          i += 1;
        }
        container.appendChild(ol);
        continue;
      }

      /** @type {string[]} */
      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^```/.test(lines[i]) &&
        !(i + 1 < lines.length && lines[i].includes('|') && parseDelim(lines[i + 1]) !== null) &&
        !/^(#{1,4})\s+/.test(lines[i]) &&
        !/^>\s?/.test(lines[i]) &&
        !/^\s*[-*]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i]) &&
        !/^---+\s*$/.test(lines[i].trim())
      ) {
        paraLines.push(lines[i]);
        i += 1;
      }
      const p = document.createElement('p');
      paraLines.forEach((pLine, idx) => {
        if (idx > 0) p.appendChild(document.createElement('br'));
        appendInlineMarkdown(p, pLine);
      });
      container.appendChild(p);
    }
  }

  // @ts-ignore
  window.renderMarkdownToDom = renderMarkdownToDom;
})();
