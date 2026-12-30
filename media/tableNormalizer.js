// @ts-check
'use strict';

/**
 * 處理從 Claude Code CLI（Unicode 框線表格、終端機寬度折行、ANSI 色碼）、
 * ChipAgents（HTML <table>、TSV Tab 分隔、EDA 底線對齊報表）複製過來的表格，
 * 轉換並依中日韓全形字寬對齊為標準 GitHub Flavored Markdown (GFM) 表格。
 *
 * 同時支援 Node.js（單元測試）與 Webview 前端（window.TableNormalizer）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    // @ts-ignore
    root.TableNormalizer = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  // eslint-disable-next-line no-control-regex
  const ANSI_RE = /\x1B\[[0-9;?]*[A-Za-z]/g;

  // Unicode 框線橫線列：┌──┬──┐、╭──┬──╮、├──┼──┤、╰──┴──╯、╔══╦══╗、+--+--+
  const BOX_BORDER_LINE_RE = /^\s*[┌╭┏╔├┣╠└╰┗╚+][─━═\-=┬┳╦┼╋╬┴┻╩+]+[┐╮┓╗┤┫╣┘╯┛╝+]\s*$/;
  // Unicode 框線資料列（以 │ ┃ ║ 開頭）
  const UNICODE_VBAR_CHARS = '│┃║';
  const UNICODE_ROW_START_RE = /^\s*[│┃║]/;
  const ASCII_ROW_FULL_RE = /^\s*\|.*\|\s*$/;

  /**
   * 去除終端機複製可能殘留的 ANSI 控制碼與零寬字元
   * @param {string} text
   * @returns {string}
   */
  function stripAnsi(text) {
    return (text || '').replace(ANSI_RE, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }

  /**
   * 計算字串在等寬字型下的東亞視覺欄寬（中日韓與全形字元計為 2，ASCII 計為 1）
   * @param {string} str
   * @returns {number}
   */
  function displayWidth(str) {
    let w = 0;
    for (const ch of str) {
      const cp = ch.codePointAt(0) || 0;
      if (
        (cp >= 0x1100 && cp <= 0x115f) ||
        (cp >= 0x2e80 && cp <= 0x303e) ||
        (cp >= 0x3040 && cp <= 0x33bf) ||
        (cp >= 0x3400 && cp <= 0x4dbf) ||
        (cp >= 0x4e00 && cp <= 0xa4cf) ||
        (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xfe30 && cp <= 0xfe6f) ||
        (cp >= 0xff01 && cp <= 0xff60) ||
        (cp >= 0xffe0 && cp <= 0xffe6) ||
        (cp >= 0x1f300 && cp <= 0x1faff)
      ) {
        w += 2;
      } else {
        w += 1;
      }
    }
    return w;
  }

  /**
   * 是否為東亞全形／漢字（合併折行時不需補空白）
   * @param {string} ch
   * @returns {boolean}
   */
  function isCjkChar(ch) {
    if (!ch) return false;
    return /[\u2e80-\u9fff\uf900-\ufaff\uff01-\uff60]/.test(ch);
  }

  /**
   * 智慧合併同一儲存格因終端機欄寬而折成多行的文字
   * @param {string[]} lines
   * @returns {string}
   */
  function mergeWrappedCellLines(lines) {
    const trimmed = lines.map((s) => s.trim()).filter(Boolean);
    if (trimmed.length === 0) return '';
    if (trimmed.length === 1) return trimmed[0];

    let acc = trimmed[0];
    for (let i = 1; i < trimmed.length; i++) {
      const next = trimmed[i];
      // 若下一行是明確的條列項目，保留 <br> 換行
      if (/^([-*•]|\d+\.)\s+/.test(next)) {
        acc += '<br>' + next;
        continue;
      }
      const prevLast = [...acc].pop() || '';
      const nextFirst = [...next][0] || '';
      if (isCjkChar(prevLast) || isCjkChar(nextFirst)) {
        acc += next;
      } else {
        acc += ' ' + next;
      }
    }
    return acc;
  }

  /**
   * 跳脫儲存格內會破壞 GFM 表格的直線符號（保留行內程式碼外的跳脫）
   * @param {string} cell
   * @returns {string}
   */
  function sanitizeMarkdownCell(cell) {
    const singleLine = (cell || '')
      .replace(/\r?\n+/g, '<br>')
      .replace(/\s+/g, ' ')
      .trim();
    // 將未跳脫的 | 轉為 \|
    return singleLine.replace(/(?<!\\)\|/g, '\\|');
  }

  /**
   * 將二維字串陣列格式化為依中日韓視覺寬度對齊的 GFM Markdown 表格
   * @param {string[][]} rows 第一列為表頭
   * @param {Array<'left' | 'center' | 'right'>} [alignments]
   * @returns {string}
   */
  function buildAlignedMarkdownTable(rows, alignments) {
    if (!rows || rows.length === 0) return '';
    const colCount = Math.max(...rows.map((r) => r.length));
    if (colCount === 0) return '';

    const cleanRows = rows.map((row) => {
      const out = [];
      for (let c = 0; c < colCount; c++) {
        out.push(sanitizeMarkdownCell(row[c] ?? ''));
      }
      return out;
    });

    const colWidths = new Array(colCount).fill(3);
    for (const row of cleanRows) {
      for (let c = 0; c < colCount; c++) {
        colWidths[c] = Math.max(colWidths[c], displayWidth(row[c]));
      }
    }

    /**
     * @param {string} text
     * @param {number} targetWidth
     * @param {'left' | 'center' | 'right'} align
     */
    const padCell = (text, targetWidth, align) => {
      const pad = Math.max(0, targetWidth - displayWidth(text));
      if (align === 'right') return ' '.repeat(pad) + text;
      if (align === 'center') {
        const left = Math.floor(pad / 2);
        return ' '.repeat(left) + text + ' '.repeat(pad - left);
      }
      return text + ' '.repeat(pad);
    };

    const header = cleanRows[0];
    const headerLine = '| ' + header.map((cell, c) => padCell(cell, colWidths[c], alignments?.[c] || 'left')).join(' | ') + ' |';

    const sepLine = '| ' + colWidths.map((w, c) => {
      const align = alignments?.[c] || 'left';
      if (align === 'center') return ':' + '-'.repeat(Math.max(1, w - 2)) + ':';
      if (align === 'right') return '-'.repeat(Math.max(2, w - 1)) + ':';
      return '-'.repeat(Math.max(3, w));
    }).join(' | ') + ' |';

    const bodyLines = cleanRows.slice(1).map(
      (row) => '| ' + row.map((cell, c) => padCell(cell, colWidths[c], alignments?.[c] || 'left')).join(' | ') + ' |',
    );

    return [headerLine, sepLine, ...bodyLines].join('\n');
  }

  /**
   * 計算框線邊界列包含幾個欄位（例如 ┌──┬──┬──┐ 有 3 欄、4 條垂直線）
   * @param {string} borderLine
   * @returns {number}
   */
  function countColumnsFromBorder(borderLine) {
    const t = borderLine.trim();
    const inner = t.slice(1, -1);
    const segments = inner.split(/[┬┳╦┼╋╬┴┻╩+]/);
    return segments.filter((s) => s.length > 0).length;
  }

  /**
   * 依指定的垂直框線字元切出單列各欄文字
   * @param {string} line
   * @param {RegExp} vbarRe
   * @returns {string[]}
   */
  function splitBoxRowCells(line, vbarRe) {
    const t = line.trim();
    const parts = t.split(vbarRe);
    // 去掉前後外框邊界切出的空字串
    if (parts.length >= 2) {
      return parts.slice(1, -1);
    }
    return parts;
  }

  /**
   * 解析單一 Unicode／ASCII 框線表格區塊（支援 Claude Code CLI 圓角框線、儲存格內多行折行、終端機寬度硬斷行）
   * @param {string[]} rawLines
   * @returns {string | null}
   */
  function convertBoxTableBlock(rawLines) {
    const borderIndices = [];
    for (let i = 0; i < rawLines.length; i++) {
      if (BOX_BORDER_LINE_RE.test(rawLines[i])) {
        borderIndices.push(i);
      }
    }
    if (borderIndices.length < 2) return null;

    const expectedCols = countColumnsFromBorder(rawLines[borderIndices[0]]);
    if (expectedCols < 1) return null;
    const expectedVBars = expectedCols + 1;

    const isAsciiPlus = rawLines[borderIndices[0]].trim().startsWith('+');
    const vbarRe = isAsciiPlus ? /[|│┃║]/ : /[│┃║]/;
    const countVBars = (/** @type {string} */ s) => (s.match(new RegExp(vbarRe.source, 'g')) || []).length;

    // 第一步：修復因終端機視窗過窄而被硬斷成兩行的單一物理列
    /** @type {Array<{ kind: 'border' } | { kind: 'row', cells: string[] }>} */
    const tokens = [];
    let i = 0;
    while (i < rawLines.length) {
      const line = rawLines[i];
      if (!line.trim()) {
        i += 1;
        continue;
      }
      if (BOX_BORDER_LINE_RE.test(line)) {
        tokens.push({ kind: 'border' });
        i += 1;
        continue;
      }

      let combined = line.trim();
      while (
        i + 1 < rawLines.length &&
        !BOX_BORDER_LINE_RE.test(rawLines[i + 1]) &&
        countVBars(combined) < expectedVBars
      ) {
        const nextTrim = rawLines[i + 1].trim();
        if (!nextTrim) break;
        const lastCh = [...combined].pop() || '';
        const firstCh = [...nextTrim][0] || '';
        combined += (isCjkChar(lastCh) || isCjkChar(firstCh) ? '' : ' ') + nextTrim;
        i += 1;
      }

      if (countVBars(combined) < 2) {
        return null;
      }
      tokens.push({ kind: 'row', cells: splitBoxRowCells(combined, vbarRe) });
      i += 1;
    }

    // 第二步：將兩個 border 之間的列分組為區段（section）
    /** @type {string[][][]} */
    const sections = [];
    /** @type {string[][]} */
    let currentSection = [];
    for (const tok of tokens) {
      if (tok.kind === 'border') {
        if (currentSection.length > 0) {
          sections.push(currentSection);
          currentSection = [];
        }
      } else {
        currentSection.push(tok.cells);
      }
    }
    if (currentSection.length > 0) {
      sections.push(currentSection);
    }

    if (sections.length === 0) return null;

    /** @type {string[][]} */
    const logicalRows = [];

    if (sections.length >= 3) {
      // 每個邏輯列之間都有 ├───┼───┤ 分隔（Claude Code CLI 多行表格標準輸出）：同一區段內的多行合併為單一列
      for (const sec of sections) {
        const merged = [];
        for (let c = 0; c < expectedCols; c++) {
          merged.push(mergeWrappedCellLines(sec.map((r) => r[c] ?? '')));
        }
        logicalRows.push(merged);
      }
    } else if (sections.length === 2) {
      // 第一區段為表頭，第二區段為表身（表身列之間沒有 ├───┼───┤）
      const headerMerged = [];
      for (let c = 0; c < expectedCols; c++) {
        headerMerged.push(mergeWrappedCellLines(sections[0].map((r) => r[c] ?? '')));
      }
      logicalRows.push(headerMerged);

      for (const row of sections[1]) {
        const trimmedCells = row.map((c) => (c ?? '').trim());
        // 若第一欄為空但其他欄有字，且上一列已存在表身列，視為上一列的折行延續
        if (
          expectedCols >= 2 &&
          logicalRows.length >= 2 &&
          trimmedCells[0] === '' &&
          trimmedCells.slice(1).some(Boolean)
        ) {
          const prev = logicalRows[logicalRows.length - 1];
          for (let c = 1; c < expectedCols; c++) {
            if (trimmedCells[c]) {
              prev[c] = mergeWrappedCellLines([prev[c], trimmedCells[c]]);
            }
          }
        } else {
          const normalized = [];
          for (let c = 0; c < expectedCols; c++) {
            normalized.push(trimmedCells[c] ?? '');
          }
          logicalRows.push(normalized);
        }
      }
    } else {
      // 只有一個區段（無表頭分隔線）：第一列當表頭，其餘當資料列
      for (const row of sections[0]) {
        const normalized = [];
        for (let c = 0; c < expectedCols; c++) {
          normalized.push((row[c] ?? '').trim());
        }
        logicalRows.push(normalized);
      }
    }

    if (logicalRows.length === 0) return null;
    return buildAlignedMarkdownTable(logicalRows);
  }

  /**
   * 偵測並轉換 Tab 分隔（TSV）表格（例如從網頁／試算表複製的純文字）
   * @param {string[]} lines
   * @returns {string | null}
   */
  function tryConvertTsvLines(lines) {
    const nonEmpty = lines.filter((l) => l.trim().length > 0);
    if (nonEmpty.length < 2) return null;
    if (!nonEmpty.every((l) => l.includes('\t'))) return null;

    const splitRows = nonEmpty.map((l) => l.split('\t').map((c) => c.trim()));
    const colCounts = splitRows.map((r) => r.length);
    const firstCols = colCounts[0];
    if (firstCols < 2) return null;
    // 允許最後一欄偶爾省略尾端空 tab，但欄數需大致一致
    const consistent = colCounts.every((n) => Math.abs(n - firstCols) <= 1 && n >= 2);
    if (!consistent) return null;

    return buildAlignedMarkdownTable(splitRows);
  }

  /**
   * 偵測並轉換 EDA / ChipAgents CLI 常見的底線欄位對齊報表：
   *   Signal       Width   Dir     Description
   *   ----------   -----   -----   ------------------
   *   axi_awvalid  1       input   Write address valid
   * @param {string[]} lines
   * @returns {string | null}
   */
  function tryConvertSpaceUnderlinedTable(lines) {
    const trimmedLines = lines.filter((l) => l.trim().length > 0);
    if (trimmedLines.length < 3) return null;

    // 尋找由多段 --- 並以空白隔開的底線列（通常在第 2 列）
    if (!/^\s*-{2,}(\s+-{2,})+\s*$/.test(trimmedLines[1])) {
      return null;
    }

    // 根據底線列的每個 dash 區段定位欄位起訖位置
    const underline = trimmedLines[1];
    /** @type {Array<{ start: number, end: number }>} */
    const spans = [];
    const re = /-{2,}/g;
    let m;
    while ((m = re.exec(underline)) !== null) {
      spans.push({ start: m.index, end: m.index + m[0].length });
    }
    if (spans.length < 2) return null;

    /**
     * @param {string} rowLine
     * @returns {string[]}
     */
    const sliceBySpans = (rowLine) => {
      return spans.map((sp, idx) => {
        const from = idx === 0 ? 0 : sp.start;
        const to = idx === spans.length - 1 ? rowLine.length : spans[idx + 1].start;
        return rowLine.slice(from, to).trim();
      });
    };

    const header = sliceBySpans(trimmedLines[0]);
    const body = trimmedLines.slice(2).map(sliceBySpans);
    return buildAlignedMarkdownTable([header, ...body]);
  }

  /**
   * 解析既有 GFM Markdown 管道列，並重新對齊欄寬
   * @param {string} line
   * @returns {string[]}
   */
  function splitGfmPipeRow(line) {
    let t = line.trim();
    if (t.startsWith('|')) t = t.slice(1);
    if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1);

    /** @type {string[]} */
    const cells = [];
    let cur = '';
    let inCode = false;
    for (let i = 0; i < t.length; i++) {
      const ch = t[i];
      if (ch === '`') {
        inCode = !inCode;
        cur += ch;
      } else if (ch === '\\' && i + 1 < t.length && t[i + 1] === '|') {
        cur += '\\|';
        i += 1;
      } else if (ch === '|' && !inCode) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  /**
   * 判斷是否為 GFM 表格分隔列（例如 | :--- | :---: | ---: |）
   * @param {string} line
   * @returns {Array<'left' | 'center' | 'right'> | null}
   */
  function parseGfmDelimiterRow(line) {
    if (!line || !line.includes('|') || !line.includes('-')) return null;
    const cells = splitGfmPipeRow(line);
    if (cells.length === 0) return null;
    /** @type {Array<'left' | 'center' | 'right'>} */
    const aligns = [];
    for (const c of cells) {
      if (!/^:?-{1,}:?$/.test(c)) return null;
      if (c.startsWith(':') && c.endsWith(':')) aligns.push('center');
      else if (c.endsWith(':')) aligns.push('right');
      else aligns.push('left');
    }
    return aligns;
  }

  /**
   * 掃描整段純文字，將程式碼區塊 (```) 以外的所有 Unicode/ASCII 框線表格、TSV 表格、
   * EDA 底線表格及未對齊的 GFM 表格統一轉換／對齊為標準 GFM Markdown 表格。
   * @param {string} inputText
   * @returns {{ text: string, changed: boolean }}
   */
  function normalizeTablesInText(inputText) {
    const cleaned = stripAnsi(inputText);
    const lines = cleaned.split('\n');

    // 若整段貼上內容就是 TSV 或 EDA 底線表格，直接整塊轉換
    const wholeTsv = tryConvertTsvLines(lines);
    if (wholeTsv) {
      return { text: wholeTsv, changed: wholeTsv !== inputText };
    }
    const wholeUnderlined = tryConvertSpaceUnderlinedTable(lines);
    if (wholeUnderlined) {
      return { text: wholeUnderlined, changed: wholeUnderlined !== inputText };
    }

    /** @type {string[]} */
    const out = [];
    let i = 0;
    let inFence = false;

    while (i < lines.length) {
      const line = lines[i];

      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        out.push(line);
        i += 1;
        continue;
      }

      if (inFence) {
        out.push(line);
        i += 1;
        continue;
      }

      // 1. 偵測 Unicode / ASCII 框線表格區塊
      if (BOX_BORDER_LINE_RE.test(line) || UNICODE_ROW_START_RE.test(line)) {
        let end = i;
        let sawBorder = BOX_BORDER_LINE_RE.test(line);
        const isAscii = line.trim().startsWith('+');

        while (end + 1 < lines.length) {
          const next = lines[end + 1];
          if (BOX_BORDER_LINE_RE.test(next)) {
            sawBorder = true;
            end += 1;
          } else if (UNICODE_ROW_START_RE.test(next) || (isAscii && ASCII_ROW_FULL_RE.test(next))) {
            end += 1;
          } else if (
            // 終端機硬斷行的延續行（上一行尚未關閉右框線，且下一行含有框線字元）
            next.trim() &&
            !/^\s*```/.test(next) &&
            new RegExp(`[${UNICODE_VBAR_CHARS}${isAscii ? '|' : ''}]`).test(next)
          ) {
            end += 1;
          } else {
            break;
          }
        }

        if (sawBorder && end > i) {
          const converted = convertBoxTableBlock(lines.slice(i, end + 1));
          if (converted) {
            out.push(converted);
            i = end + 1;
            continue;
          }
        }
      }

      // 2. 偵測段落內的 EDA 底線表格
      if (
        i + 2 < lines.length &&
        line.trim() &&
        /^\s*-{2,}(\s+-{2,})+\s*$/.test(lines[i + 1])
      ) {
        let end = i + 2;
        while (end + 1 < lines.length && lines[end + 1].trim() && !/^\s*```/.test(lines[end + 1])) {
          end += 1;
        }
        const convertedEda = tryConvertSpaceUnderlinedTable(lines.slice(i, end + 1));
        if (convertedEda) {
          out.push(convertedEda);
          i = end + 1;
          continue;
        }
      }

      // 3. 偵測既有 GFM 表格並依中日韓字寬重新對齊
      if (
        i + 1 < lines.length &&
        line.includes('|') &&
        parseGfmDelimiterRow(lines[i + 1]) !== null
      ) {
        const aligns = parseGfmDelimiterRow(lines[i + 1]) || [];
        const gfmRows = [splitGfmPipeRow(line)];
        let end = i + 1;
        while (end + 1 < lines.length && lines[end + 1].includes('|') && lines[end + 1].trim()) {
          gfmRows.push(splitGfmPipeRow(lines[end + 1]));
          end += 1;
        }
        out.push(buildAlignedMarkdownTable(gfmRows, aligns));
        i = end + 1;
        continue;
      }

      out.push(line);
      i += 1;
    }

    const resultText = out.join('\n');
    return { text: resultText, changed: resultText !== inputText };
  }

  /**
   * 從瀏覽器剪貼簿的 text/html 解析 <table> 為標準 GFM Markdown 表格（適用 ChipAgents 網頁介面複製）
   * 只在整個 HTML 主體為單一表格（無大段其他文章內容）時接手轉換，避免誤轉整篇混合文章。
   * @param {string} html
   * @returns {string | null}
   */
  function convertClipboardHtmlTable(html) {
    if (!html || typeof DOMParser === 'undefined' || !/<table[\s>]/i.test(html)) {
      return null;
    }
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const tables = doc.querySelectorAll('table');
      if (tables.length !== 1) return null;

      const table = tables[0];
      // 若 table 之外還有大量段落文字，交回純文字貼上處理
      const cloneBody = /** @type {HTMLElement} */ (doc.body.cloneNode(true));
      cloneBody.querySelectorAll('table, style, script, meta').forEach((n) => n.remove());
      if ((cloneBody.textContent || '').trim().length > 40) {
        return null;
      }

      /** @type {string[][]} */
      const rows = [];
      for (const tr of Array.from(table.querySelectorAll('tr'))) {
        // 避免抓到巢狀子表格的 tr
        if (tr.closest('table') !== table) continue;
        const cells = Array.from(tr.children).filter(
          (el) => el.tagName === 'TH' || el.tagName === 'TD',
        );
        if (cells.length === 0) continue;

        /** @type {string[]} */
        const rowValues = [];
        for (const cell of cells) {
          const cellClone = /** @type {HTMLElement} */ (cell.cloneNode(true));
          cellClone.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
          const text = (cellClone.textContent || '').trim();
          const span = Math.max(1, Math.min(12, Number(cell.getAttribute('colspan')) || 1));
          rowValues.push(text);
          for (let k = 1; k < span; k++) rowValues.push('');
        }
        rows.push(rowValues);
      }

      if (rows.length === 0) return null;
      return buildAlignedMarkdownTable(rows);
    } catch {
      return null;
    }
  }

  return {
    stripAnsi,
    displayWidth,
    mergeWrappedCellLines,
    buildAlignedMarkdownTable,
    convertBoxTableBlock,
    tryConvertTsvLines,
    tryConvertSpaceUnderlinedTable,
    splitGfmPipeRow,
    parseGfmDelimiterRow,
    normalizeTablesInText,
    convertClipboardHtmlTable,
  };
});
