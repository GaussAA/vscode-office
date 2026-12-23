import {
  ROWS,
  clickNextPage,
  expect,
  firstRowCell,
  json,
  jumpJsonl,
  luminance,
  openEmptyJsonl,
  openJsonl,
  openParquet,
  pageSize,
  pagerState,
  rangeOf,
  unexpected,
} from "../helpers.mjs";

/** 19 scenario(s); the runner concatenates these lists. */
export default [
  {
    name: "parquet-grid-semantics",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const state = json(
        await page.evaluate(`JSON.stringify((() => {
                const wrap = document.querySelector('.parquet-viewer__table-wrap');
                const rows = [...document.querySelectorAll('.ant-table-tbody-virtual-holder-inner > *')];
                const cells = [...(rows[0]?.querySelectorAll('.ant-table-cell') ?? [])];
                const header = [...document.querySelectorAll('.parquet-table thead th')];
                return {
                    grid: wrap?.getAttribute('role'),
                    rowcount: wrap?.getAttribute('aria-rowcount'),
                    colcount: wrap?.getAttribute('aria-colcount'),
                    label: wrap?.getAttribute('aria-label'),
                    rowRole: rows[0]?.getAttribute('role'),
                    rowIndex: rows[0]?.getAttribute('aria-rowindex'),
                    cellRole: cells[1]?.getAttribute('role'),
                    cellCol: cells[1]?.getAttribute('aria-colindex'),
                    indexRole: cells[0]?.getAttribute('role'),
                    indexCol: cells[0]?.getAttribute('aria-colindex'),
                    // The filler column that absorbs leftover width is not a column of the
                    // file: it carries no aria-colindex and is hidden from assistive tech.
                    headerRoles: [...new Set(header
                        .filter(th => th.getAttribute('aria-colindex'))
                        .map(th => th.getAttribute('role')))],
                    headerCols: header
                        .map(th => th.getAttribute('aria-colindex'))
                        .filter(Boolean),
                    tableRoles: [...new Set([...document.querySelectorAll('.parquet-table table')]
                        .map(t => t.getAttribute('role')))],
                };
            })())`),
      );
      // The keyboard model is a grid: roving tabindex, arrows, Enter. Without the roles a
      // screen reader sees a flat run of labelled spans and cannot say which column a cell is in.
      expect(state.grid === "grid", `the table is not a grid (role=${state.grid})`);
      expect(state.rowcount === "300", `grid row count: ${state.rowcount}`);
      expect(state.colcount === "5", `grid column count: ${state.colcount}`);
      expect(state.label === "parquet-sample", `grid is unnamed: ${state.label}`);
      expect(state.rowRole === "row", `row role: ${state.rowRole}`);
      expect(state.rowIndex === "1", `first row is not row 1: ${state.rowIndex}`);
      expect(state.cellRole === "gridcell", `cell role: ${state.cellRole}`);
      expect(state.cellCol === "2", `cell column index: ${state.cellCol}`);
      expect(state.indexRole === "rowheader", `index column role: ${state.indexRole}`);
      expect(state.indexCol === "1", `index column position: ${state.indexCol}`);
      expect(
        state.headerRoles.length === 1 && state.headerRoles[0] === "columnheader",
        `header roles: ${JSON.stringify(state.headerRoles)}`,
      );
      expect(
        state.headerCols[0] === "1" && state.headerCols.at(-1) === "5",
        `header column indices: ${JSON.stringify(state.headerCols)}`,
      );
      // A `<table>` inside a `grid` is not a valid child; the header shell keeps its cells but
      // loses the table role.
      expect(
        state.tableRoles.length === 1 && state.tableRoles[0] === "presentation",
        `header table role: ${JSON.stringify(state.tableRoles)}`,
      );
      return "grid roles, row/column indices and an unnamed header shell";
    },
  },
  {
    name: "parquet-nested-columns",
    async run({ page, base }) {
      await openParquet(page, base, "?nested=1");

      const state = json(
        await page.evaluate(`JSON.stringify({
                names: [...document.querySelectorAll('.parquet-viewer__list-name')].map(n => n.textContent),
                firstRow: [...((${ROWS}[0])?.querySelectorAll('.parquet-viewer__cell') ?? [])].map(n => n.textContent),
            })`),
      );
      expect(
        state.names.join(",") === "id,tags,meta",
        `nested column names: ${state.names.join(",")}`,
      );
      expect(
        !state.names.some((name) => name.includes(".list.element")),
        "a physical leaf path leaked into the column list",
      );
      expect(
        state.firstRow.join("|").includes('["ko","en"]'),
        `LIST cell did not render JSON: ${state.firstRow.join("|")}`,
      );
      const syntax = json(
        await page.evaluate(`JSON.stringify({
                strings: document.querySelectorAll('.parquet-viewer__cell--json .parquet-viewer__json-token--string').length,
                punct: document.querySelectorAll('.parquet-viewer__cell--json .parquet-viewer__json-token--punct').length,
            })`),
      );
      expect(syntax.strings >= 2, `LIST strings were not tokenised: ${JSON.stringify(syntax)}`);
      expect(syntax.punct >= 3, `LIST punctuation was not tokenised: ${JSON.stringify(syntax)}`);
      return "top-level names + syntax-highlighted JSON cell";
    },
  },
  {
    name: "parquet-json-links-column-jump",
    async run({ page, base }) {
      await openParquet(page, base, "?preview=1");
      const before = json(
        await page.evaluate(`JSON.stringify({
                strings: document.querySelectorAll('.parquet-viewer__json-token--string').length,
                keys: document.querySelectorAll('.parquet-viewer__json-token--key').length,
                links: document.querySelectorAll('.parquet-viewer__cell--link a').length,
                unsafeLinks: [...document.querySelectorAll('.parquet-viewer__cell--link a')]
                    .filter(a => !/^https?:\\/\\//.test(a.getAttribute('href') ?? '')).length,
                // One tab stop for the whole grid: the anchor stays out of the tab order, so
                // the cell has to say that Enter opens it.
                linkTabs: [...new Set([...document.querySelectorAll('.parquet-viewer__cell-link')]
                    .map(a => a.getAttribute('tabindex')))],
                linkShortcuts: [...new Set([...document.querySelectorAll('.parquet-viewer__cell--link')]
                    .map(cell => cell.getAttribute('aria-keyshortcuts')))],
                urlHeaderLeft: document.querySelector('.parquet-table th:last-child')?.getBoundingClientRect().left ?? null,
                wrapRight: document.querySelector('.parquet-viewer__table-wrap')?.getBoundingClientRect().right ?? null,
            })`),
      );
      expect(before.strings > 0, `JSON list strings missing: ${JSON.stringify(before)}`);
      expect(before.keys > 0, `JSON object keys missing: ${JSON.stringify(before)}`);
      expect(before.links === 4, `expected 4 safe URL cells, got ${before.links}`);
      expect(before.unsafeLinks === 0, `unsafe href rendered: ${JSON.stringify(before)}`);
      expect(
        before.linkTabs.length === 1 && before.linkTabs[0] === "-1",
        `a link became a tab stop: ${JSON.stringify(before.linkTabs)}`,
      );
      expect(
        before.linkShortcuts.length === 1 && before.linkShortcuts[0] === "Enter",
        `the link cell does not advertise its key: ${JSON.stringify(before.linkShortcuts)}`,
      );

      // A jump only means something once the table can scroll sideways. Before the virtual list
      // has measured its content, every retry inside the jump lands on a table that is still one
      // viewport wide, so the click is spent on arithmetic that cannot move anything.
      const scrollable = await page.waitFor(
        `(() => {
                const wrap = document.querySelector('.parquet-viewer__table-wrap');
                const inner = wrap?.querySelector('.ant-table-tbody-virtual-holder-inner');
                return !!wrap && !!inner && inner.scrollWidth > wrap.clientWidth + 1;
            })()`,
        6000,
      );
      expect(
        scrollable,
        "the table never overflowed horizontally: a column jump has nothing to measure",
      );

      const jump = json(
        await page.evaluate(`(() => {
                const item = [...document.querySelectorAll('.parquet-viewer__list-item')]
                    .find(button => button.querySelector('.parquet-viewer__list-name')?.textContent === 'url');
                item?.click();
                return JSON.stringify({ found: !!item });
            })()`),
      );
      expect(jump.found, "the url field is missing from the schema sidebar"); // What has to become visible is the cell the user would click. The header is a second,
      // separately synced surface: measuring it here failed whenever the body had already
      // scrolled to its limit and the header had not caught up (body 1624 wide, scrolled to
      // its 385 px maximum, header still at 1749 against a 1500 right edge).
      const arrived = await page.waitFor(
        `(() => {
                const cell = document.querySelector('.parquet-viewer__cell--link')?.closest('.ant-table-cell, td');
                const wrap = document.querySelector('.parquet-viewer__table-wrap')?.getBoundingClientRect();
                if (!cell || !wrap) return false;
                const rect = cell.getBoundingClientRect();
                return rect.width > 0 && rect.left >= wrap.left && rect.left < wrap.right;
            })()`,
        6000,
      );
      if (!arrived) {
        const diag = await page.evaluate(`JSON.stringify((() => {
                const wrap = document.querySelector('.parquet-viewer__table-wrap');
                const body = wrap?.querySelector('.ant-table-tbody-virtual');
                const track = wrap?.querySelector('.ant-table-tbody-virtual-scrollbar-horizontal');
                const thumb = track?.querySelector('.ant-table-tbody-virtual-scrollbar-thumb');
                const inner = wrap?.querySelector('.ant-table-tbody-virtual-holder-inner');
                return {
                    wrapW: wrap?.clientWidth, wrapLeft: wrap?.getBoundingClientRect().left,
                    innerW: inner?.scrollWidth, innerLeft: inner?.getBoundingClientRect().left,
                    innerTransform: inner ? getComputedStyle(inner).transform : null,
                    trackW: track?.getBoundingClientRect().width,
                    thumbW: thumb?.getBoundingClientRect().width,
                    thumbLeft: thumb?.getBoundingClientRect().left,
                    headerLeft: document.querySelector('.parquet-table th:last-child')?.getBoundingClientRect().left,
                    // Distinguishes the two ways this can fail: the click never reached the
                    // handler (no active column anywhere) or it did and the scroll did not
                    // follow (active column tinted, viewport still at offset 0).
                    activeHeaders: document.querySelectorAll('.parquet-table th.parquet-viewer__column--active').length,
                    activeCells: document.querySelectorAll('.ant-table-tbody-virtual .ant-table-cell.parquet-viewer__column--active').length,
                    selectedFields: document.querySelectorAll('.parquet-viewer__list-item--active').length,
                    clickedField: document.querySelector('.parquet-viewer__list-item--active')?.getAttribute('data-column') ?? null,
                    headerColumns: document.querySelectorAll('.ant-table-header th[aria-colindex]').length,
                    bodyColumns: document.querySelectorAll('.ant-table-tbody-virtual [role="gridcell"][aria-colindex]').length,
                };
            })())`);
        throw new Error(`schema click did not bring the URL column into view: ${diag}`);
      }

      const after = json(
        await page.evaluate(`JSON.stringify({
                urlHeaderLeft: document.querySelector('.parquet-table th:last-child')?.getBoundingClientRect().left ?? null,
                wrapLeft: document.querySelector('.parquet-viewer__table-wrap')?.getBoundingClientRect().left ?? null,
                wrapRight: document.querySelector('.parquet-viewer__table-wrap')?.getBoundingClientRect().right ?? null,
                active: document.querySelectorAll('.parquet-viewer__list-item--active').length,
                current: document.querySelector('.parquet-viewer__list-item--active')?.getAttribute('aria-current'),
                activeHeader: document.querySelectorAll('.parquet-table th.parquet-viewer__column--active').length,
                activeCell: document.querySelectorAll('.ant-table-tbody-virtual .ant-table-cell.parquet-viewer__column--active').length,
            })`),
      );
      expect(
        before.urlHeaderLeft !== null &&
          before.wrapRight !== null &&
          before.urlHeaderLeft >= before.wrapRight,
        `URL column was already visible before the jump: ${JSON.stringify(before)}`,
      );
      // The header's position is deliberately not asserted here: it is synced separately from
      // the body and can lag one frame behind the virtual scroller, which made this scenario
      // fail about one run in two while the cell itself was already in view. Visibility is
      // checked against the cell above; the header only has to carry its tint.
      expect(
        after.active === 1 && after.current === "true",
        `schema item not active: ${JSON.stringify(after)}`,
      );
      expect(after.activeHeader >= 1, `target header not tinted: ${JSON.stringify(after)}`);
      expect(after.activeCell > 0, `target cells not tinted: ${JSON.stringify(after)}`);

      const opened = json(
        await page.evaluate(`(async () => {
                document.querySelector('.parquet-viewer__cell--link a')?.click();
                await new Promise(resolve => setTimeout(resolve, 50));
                return JSON.stringify({
                    calls: window.__openExternalCalls ?? [],
                    href: document.querySelector('.parquet-viewer__cell--link a')?.getAttribute('href') ?? null,
                });
            })()`),
      );
      expect(
        opened.href === "https://huggingface.co/datasets/alpha",
        `link href was not normalised: ${opened.href}`,
      );
      expect(
        opened.calls.includes("https://huggingface.co/datasets/alpha"),
        `openExternal was not emitted: ${JSON.stringify(opened.calls)}`,
      );
      // The header is a separate scroll surface; a jump that moves only the body leaves the
      // column labels one or two columns away from the values under them.
      // The jump is animated (~200-400 ms) and the cell is already "in view" while it slides in,
      // so wait for the header to settle under it before asserting the end state.
      const alignmentExpr = `(() => {
                const cell = document.querySelector('.parquet-viewer__cell--link')?.closest('.ant-table-cell, td');
                const head = [...document.querySelectorAll('.parquet-table thead th')].at(-1);
                if (!cell || !head) return null;
                return Math.abs(head.getBoundingClientRect().left - cell.getBoundingClientRect().left);
            })()`;
      await page.waitFor(
        `(() => { const d = ${alignmentExpr}; return d !== null && d < 2; })()`,
        4000,
      );
      const alignment = json(await page.evaluate(`JSON.stringify({ diff: ${alignmentExpr} })`));
      expect(
        typeof alignment.diff === "number" && alignment.diff < 2,
        `header and body disagree by ${alignment.diff}px`,
      );
      return "JSON syntax + safe links + schema column jump (header aligned)";
    },
  },
  {
    name: "parquet-restore-page",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const size = await pageSize(page);
      await clickNextPage(page);
      const second = await pagerState(page);
      expect(second.range === rangeOf(size, 1, 300), `page 2 range: ${second.range}`);

      // A fresh document with the same localStorage: exactly what a tab switch does once
      // the webview is allowed to be destroyed while kept hidden. Wait for the rows too:
      // the pager text updates before the page's cells arrive, so asserting on the range
      // alone races the table (this started failing on antd 6, whose render order differs).
      await page.navigate(`${base}/harness-parquet?mixed=1`);
      // Restoring is row-based now, so the expected range is the page holding that row.
      const expected = rangeOf(size, 1, 300);
      const firstRowNumber = String(size + 1);
      const restored = await page.waitFor(
        `document.querySelector('.parquet-viewer__pager-info')?.innerText === ${JSON.stringify(expected)}` +
          ` && (${ROWS}[0])?.children[0]?.innerText === ${JSON.stringify(firstRowNumber)}`,
        15000,
      );
      const after = await pagerState(page);
      expect(
        restored,
        `page was not restored with its rows, got ${after.range} / row ${after.first}`,
      );
      return `reloaded onto ${after.range}`;
    },
  },
  {
    name: "parquet-large-jump",
    async run({ page, base }) {
      await openParquet(page, base, "?big=1");
      const size = await pageSize(page);
      const state = await pagerState(page);
      expect(state.range === rangeOf(size, 0, 250000), `large range: ${state.range}`);

      // Leaving the field is not a decision, and it used to be: the jump fired on blur, so
      // looking at the table mid-edit navigated away. Only Enter and Go act now.
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__row-jump input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, '100');
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.focus();
                input.blur();
            })()`);
      await new Promise((resolve) => setTimeout(resolve, 400));
      const afterBlur = await page.evaluate(
        `document.querySelector('.parquet-viewer__pager-info')?.innerText ?? ''`,
      );
      expect(afterBlur === rangeOf(size, 0, 250000), `blur applied a row jump: ${afterBlur}`);
      // Enter is the contract.
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__row-jump input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, '100');
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.focus();
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
                input.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', bubbles: true }));
            })()`);
      const entered = await page.waitFor(
        `(document.querySelector('.parquet-viewer__pager-info')?.innerText ?? '') === ${JSON.stringify(rangeOf(size, Math.floor(99 / size), 250000))}`,
        8000,
      );
      expect(entered, "Enter did not apply the row jump");

      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__row-jump input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, '240000');
                input.dispatchEvent(new Event('input', { bubbles: true }));
                [...document.querySelectorAll('.parquet-viewer__pager-btn')]
                    .find(b => b.textContent.trim() === 'Go')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const expectedJump = rangeOf(size, Math.floor(239999 / size), 250000);
      const arrived = await page.waitFor(
        `(document.querySelector('.parquet-viewer__pager-info')?.innerText ?? '') === ${JSON.stringify(expectedJump)}`,
      );
      expect(arrived, `jump never reached row 240000 (expected ${expectedJump})`);
      const jumped = await pagerState(page);
      expect(jumped.range === expectedJump, `jump range: ${jumped.range}`);
      // The table is virtual: the first rendered row is whatever the scroller keeps on screen,
      // not the page's first row. What must be true is that the jumped-to row is the visible
      // target — a stronger statement than "the page starts where we asked".
      const target = await page.evaluate(
        `document.querySelector('.parquet-viewer__row--target')?.children[0]?.innerText ?? null`,
      );
      expect(target === "240000", `jump target row: ${target} (first rendered: ${jumped.first})`);
      // Landing on the row is not the same as seeing it: the tint is the only confirmation
      // that the jump arrived, and it lives on the virtual body's div cells.
      const tints = json(
        await page.evaluate(`JSON.stringify((() => {
                const rows = [...document.querySelectorAll('.ant-table-tbody-virtual-holder-inner > *')];
                const bg = (row) => row ? getComputedStyle(row.querySelector('.ant-table-cell') ?? row).backgroundColor : null;
                const plain = rows.find((row) => !/row--(alt|match|target)/.test(row.className));
                return { target: bg(document.querySelector('.parquet-viewer__row--target')), plain: bg(plain) };
            })())`),
      );
      expect(
        tints.target && tints.plain && tints.target !== tints.plain,
        "the jumped-to row carries no tint",
      );
      return "read-only + Enter and Go jumps";
    },
  },
  {
    name: "parquet-inline-buffer",
    async run({ page, base }) {
      // A virtual document arrives as base64 in the payload (GitHub Repos, `git:` history).
      // Rendering it at all proves the decode, and the range proves it is the same file.
      await openParquet(page, base, "?inline=1");
      const state = await pagerState(page);
      const size = await pageSize(page);
      expect(state.range === rangeOf(size, 0, 300), `inline range: ${state.range}`);
      expect(state.first === "1", `inline first row: ${state.first}`);
      return `inline base64 payload: ${state.range}`;
    },
  },
  {
    name: "parquet-theme-follows-vscode",
    docs: "parquet-light.png",
    async run({ page, base }) {
      // Dark: antd widgets used to stay light even under a dark view, which put a white
      // "row" box on a black toolbar.
      await openParquet(page, base, "?mixed=1&theme=dark");
      const darkRow = await luminance(page, ".parquet-viewer__row-jump");
      expect(
        darkRow !== null && darkRow < 0.5,
        `row input stayed light in a dark theme (luminance ${darkRow})`,
      );

      // Light: a native input used to keep the dark VS Code var while the page went light.
      await openParquet(page, base, "?mixed=1&theme=light");
      const lightFind = await luminance(page, ".parquet-viewer__search");
      const lightRow = await luminance(page, ".parquet-viewer__row-jump");
      expect(
        lightFind !== null && lightFind > 0.5,
        `search field stayed dark in a light theme (luminance ${lightFind})`,
      );
      expect(
        lightRow !== null && lightRow > 0.5,
        `row input stayed dark in a light theme (luminance ${lightRow})`,
      );
      return "antd + native inputs follow the VS Code theme";
    },
  },
  {
    name: "parquet-keyboard-paging",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const size = await pageSize(page);
      const press = (key, extra = "") =>
        page.evaluate(`(() => {
                const wrap = document.querySelector('.parquet-viewer__table-wrap');
                wrap.focus();
                wrap.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, bubbles: true ${extra} }));
            })()`);
      const cursorAt = () =>
        page.evaluate(`document.activeElement?.getAttribute('data-cell') ?? null`);

      await press("ArrowDown");
      const started = await page.waitFor(
        `document.activeElement?.getAttribute('data-cell') === '0:0'`,
      );
      expect(started, `keyboard cursor did not start at 0:0 (${await cursorAt()})`);
      // The focus ring and the bottom bar must agree, including on the paths that only restore
      // a cursor (cold start, page turn) rather than walking to a cell.
      const firstRow = `[...document.querySelectorAll('.ant-table-tbody-virtual-holder-inner > *')][0]
                ?.querySelectorAll('.ant-table-cell')[1]?.innerText?.trim() ?? null`;
      const selection = async () =>
        json(
          await page.evaluate(`JSON.stringify({
                label: (document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '').trim(),
                value: (document.querySelector('.parquet-viewer__selection-value')?.innerText ?? '').trim(),
                firstId: ${firstRow},
            })`),
        );
      // The focus ring and the bottom bar must agree, *and* the value must be the one under that
      // row number. A page turn used to leave "row 1" over a value from row 251.
      const synced = await selection();
      expect(
        /id · row 1\b/.test(synced.label) && synced.value === synced.firstId,
        `the bottom bar disagrees with the grid: ${JSON.stringify(synced)}`,
      );

      // A page is one screenful now, so PageDown lands exactly on the next page — the step and
      // the page agree instead of skipping rows the reader never saw.
      await press("PageDown");
      const stepped = await page.waitFor(
        `(() => {
                const cell = document.activeElement?.getAttribute('data-cell') ?? '';
                const row = Number(cell.split(':')[0]);
                const range = document.querySelector('.parquet-viewer__pager-info')?.innerText ?? '';
                return row === 0 && range === ${JSON.stringify(rangeOf(size, 1, 300))};
            })()`,
        5000,
      );
      expect(stepped, `PageDown did not turn exactly one page (${await cursorAt()})`);

      // ArrowUp at the top of a page walks back to the previous page's last row.
      await press("ArrowUp");
      const back = await page.waitFor(
        `(document.querySelector('.parquet-viewer__pager-info')?.innerText ?? '') === ${JSON.stringify(rangeOf(size, 0, 300))}`,
        5000,
      );
      expect(back, "ArrowUp did not walk back a page");
      const onLast = await page.waitFor(
        `document.activeElement?.getAttribute('data-cell') === ${JSON.stringify(`${size - 1}:0`)}`,
        5000,
      );
      expect(
        onLast,
        `the cursor did not land on the previous page's last row (${await cursorAt()})`,
      );

      // Ctrl+End reaches the end of the file; Ctrl+Home comes back.
      await press("End", ", ctrlKey: true");
      const lastPage = Math.ceil(300 / size) - 1;
      const atEnd = await page.waitFor(
        `(document.querySelector('.parquet-viewer__pager-info')?.innerText ?? '') === ${JSON.stringify(rangeOf(size, lastPage, 300))}`,
        5000,
      );
      expect(atEnd, "Ctrl+End did not reach the last page");
      await press("Home", ", ctrlKey: true");
      const atStart = await page.waitFor(
        `(document.querySelector('.parquet-viewer__pager-info')?.innerText ?? '') === ${JSON.stringify(rangeOf(size, 0, 300))}`,
        5000,
      );
      expect(atStart, "Ctrl+Home did not return to the first page");
      // After a long jump the cursor is restored from the newly loaded page, not the old one.
      const home = await page.waitFor(
        `(() => {
                const label = (document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '').trim();
                const value = (document.querySelector('.parquet-viewer__selection-value')?.innerText ?? '').trim();
                const first = ${firstRow};
                return /id · row 1\\b/.test(label) && value === first && first === '1';
            })()`,
        5000,
      );
      expect(
        home,
        `the inspector kept a value from the previous page: ${JSON.stringify(await selection())}`,
      );
      return "PageDown/PageUp, page-edge arrows and Ctrl+Home/End keep the cursor";
    },
  },
  {
    name: "parquet-inspector",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const hint = await page.evaluate(
        `document.querySelector('.parquet-viewer__selection-hint')?.innerText ?? null`,
      );
      expect(hint === "Select a cell to inspect it", `selection hint: ${hint}`);
      await page.evaluate(`(() => {
                const cell = ${firstRowCell(2)}.querySelector('.parquet-viewer__cell');
                cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const inspected = await page.waitFor(
        `/name · row 1/.test(document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '')`,
      );
      expect(inspected, "selection never showed name · row 1");
      const state = json(
        await page.evaluate(`JSON.stringify({
                label: document.querySelector('.parquet-viewer__selection-label')?.innerText ?? null,
                value: document.querySelector('.parquet-viewer__selection-value')?.innerText ?? null,
            })`),
      );
      expect(/name · row 1/.test(state.label ?? ""), `unexpected selection label: ${state.label}`);
      expect((state.value ?? "").length > 0, "selection showed no value");

      // The visible bar updates on every arrow key, so an aria-live on it queued one
      // announcement per keystroke. Assistive tech now hears the selection once it settles.
      const liveOnBar = await page.evaluate(
        `document.querySelector('.parquet-viewer__selection')?.getAttribute('aria-live') ?? null`,
      );
      expect(liveOnBar === null, `the visible bar is still a live region (${liveOnBar})`);
      const announceSelector = `(document.querySelector('.parquet-viewer__bottombar [role="status"]')?.textContent ?? '')`;
      const announcedName = await page.waitFor(`${announceSelector}.includes('name')`, 4000);
      expect(announcedName, "a settled selection was never announced");
      // Pick another cell: the region has to keep the old text until the new one settles.
      await page.evaluate(`(() => {
                const cell = ${firstRowCell(3)}.querySelector('.parquet-viewer__cell');
                cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const during = await page.evaluate(announceSelector);
      expect(
        during.includes("name"),
        `the live region updated on the click instead of settling: ${during}`,
      );
      const announcedNext = await page.waitFor(`${announceSelector}.includes('active')`, 4000);
      expect(
        announcedNext,
        `the new selection was never announced: ${await page.evaluate(announceSelector)}`,
      );

      // The selected value lives inside the bottom bar; there is no extra full-width row
      // between the table and the footer.
      const layout = json(
        await page.evaluate(`JSON.stringify({
                insideFooter: !!document.querySelector('.parquet-viewer__bottombar .parquet-viewer__selection'),
                extraRow: !!document.querySelector('.parquet-viewer__inspector-slot, .parquet-viewer__inspector'),
                tableBodyBottom: document.querySelector('.parquet-viewer__table-wrap')?.getBoundingClientRect().bottom ?? -1,
                footerTop: document.querySelector('.parquet-viewer__bottombar')?.getBoundingClientRect().top ?? -1,
            })`),
      );
      expect(layout.tableBodyBottom > 0, "table body not found");
      expect(layout.insideFooter, "selection is not inside the bottom bar");
      expect(!layout.extraRow, "a separate inspector row came back");
      expect(
        layout.tableBodyBottom <= layout.footerTop + 1,
        `table body overlaps the bottom bar: ${layout.tableBodyBottom} > ${layout.footerTop}`,
      );

      // The selection is one group. It used to stretch, which dragged its own copy/close buttons
      // to the far end of the bar, right up against the pager; the distance between the group's
      // right edge and the pager is what tells the two layouts apart.
      const grouping = json(
        await page.evaluate(`JSON.stringify((() => {
                const group = document.querySelector('.parquet-viewer__selection')?.getBoundingClientRect();
                const pager = document.querySelector('.parquet-viewer__pager')?.getBoundingClientRect();
                const copy = document.querySelector('[aria-label="Copy value"]')?.getBoundingClientRect();
                const value = document.querySelector('.parquet-viewer__selection-value')?.getBoundingClientRect();
                if (!group || !pager || !copy || !value) return { groupToPager: null, copyToValue: null };
                return {
                    groupToPager: Math.round(pager.left - group.right),
                    copyToValue: Math.round(copy.left - value.right),
                };
            })())`),
      );
      expect(
        typeof grouping.groupToPager === "number" && grouping.groupToPager > 80,
        `the selection group is stretched to the pager (${grouping.groupToPager}px apart)`,
      );
      expect(
        typeof grouping.copyToValue === "number" && grouping.copyToValue < 40,
        `copy button sits ${grouping.copyToValue}px from the value`,
      );

      // A container is previewed, not dumped: the same 320-character cap the cells use.
      await openParquet(page, base, "?preview=1");
      await page.evaluate(`(() => {
                const cell = [...document.querySelectorAll('.parquet-viewer__cell--json')][0];
                cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const previewed = await page.waitFor(
        `/meta_json|tags_json/.test(document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '')`,
        5000,
      );
      expect(previewed, "a JSON cell never reached the inspector");
      // The bar caps the preview; the full value is no longer smuggled through a native tooltip
      // (issue #46 removed it) — it lives in the panel, which is copyable and wraps.
      const capped = json(
        await page.evaluate(`JSON.stringify({
                shown: document.querySelector('.parquet-viewer__selection-value')?.innerText ?? '',
                hasTitle: document.querySelector('.parquet-viewer__selection-value')?.hasAttribute('title') ?? null,
            })`),
      );
      expect(capped.shown.length <= 340, `the inspector dumped ${capped.shown.length} chars`);
      expect(capped.hasTitle === false, "the bar still hides the full value behind a native title");

      // Clicking a link opens it *and* selects it: the one value a reader most wants to copy
      // must not be the only one the inspector can never hold.
      await page.evaluate(`(() => {
                const link = document.querySelector('.parquet-viewer__cell-link');
                link?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
            })()`);
      const linked = await page.waitFor(
        `/url/.test(document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '')`,
        5000,
      );
      expect(linked, "clicking a link did not put it in the inspector");
      const opened = await page.evaluate(`(window.__openExternalCalls ?? []).length`);
      expect(opened > 0, "the link click stopped opening the link");

      // End on the state this scenario documents: the four-column fixture with a plain cell
      // selected, not the twelve-column link fixture it just finished with.
      await openParquet(page, base, "?mixed=1");
      await page.evaluate(`(() => {
                const cell = ${firstRowCell(2)}.querySelector('.parquet-viewer__cell');
                cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const restored = await page.waitFor(
        `/name · row 1/.test(document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '')`,
        5000,
      );
      expect(restored, "the documented state did not come back");

      // A copy has to answer: the button used to stay silent, which reads as "nothing happened".
      await page.evaluate(`document.querySelector('[aria-label="Copy value"]')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
      const receipt = await page.waitFor(`!!document.querySelector('[aria-label="Copied"]')`, 4000);
      expect(receipt, "copying gave no receipt");
      // The same path is reachable from the grid, where the value actually is.
      await page.evaluate(`(() => {
                const wrap = document.querySelector('.parquet-viewer__table-wrap');
                wrap.focus();
                wrap.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
            })()`);
      const gridCopy = await page.waitFor(
        `!!document.querySelector('[aria-label="Copied"]')`,
        4000,
      );
      expect(gridCopy, "Ctrl+C on the grid did not copy the selected value");
      // Let the receipt expire: this scenario supplies the documentation screenshot, and a
      // permanent check mark would document a state that lasts 1.2 s.
      await page.waitFor(`!document.querySelector('[aria-label="Copied"]')`, 4000);

      return `${state.label} = ${state.value}`;
    },
  },
  {
    name: "parquet-value-panel",
    async run({ page, base }) {
      // Issue #46: the only way to read a value used to be a native tooltip — unselectable,
      // unwrappable, uncopyable — and DESIGN.md forbids a tooltip as the only channel.
      await openParquet(page, base, "?nested=1");
      // `nested.parquet` has a LIST and a STRUCT column: the bar can only preview a container,
      // while the panel shows the whole thing indented — exactly the meta_json case in the issue.
      const metaIndex = await page.evaluate(`(() => {
                const cells = [...(${ROWS}[0])?.children ?? []];
                return cells.findIndex((cell) => { const text = (cell.innerText ?? "").trim(); return text.startsWith("[") || text.startsWith("{"); });
            })()`);
      expect(metaIndex >= 0, `no container column found (index ${metaIndex})`);

      const state = json(
        await page.evaluate(`JSON.stringify({
                hasTitle: (${ROWS}[0])?.children[${metaIndex}]?.querySelector('.parquet-viewer__cell')?.hasAttribute('title') ?? null,
                selectionTag: document.querySelector('.parquet-viewer__selection-value')?.tagName ?? null,
            })`),
      );
      expect(
        state.hasTitle === false,
        `the cell still carries a native title (${state.hasTitle}) instead of the panel`,
      );

      await page.evaluate(`(() => {
                const cell = ${firstRowCell(metaIndex)}.querySelector('.parquet-viewer__cell');
                cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      await page.waitFor(`!!document.querySelector('.parquet-viewer__selection-value')`, 4000);

      const before = json(
        await page.evaluate(`JSON.stringify({
                tag: document.querySelector('.parquet-viewer__selection-value')?.tagName ?? null,
                expanded: document.querySelector('.parquet-viewer__selection-value')?.getAttribute('aria-expanded'),
                barText: document.querySelector('.parquet-viewer__selection-value')?.innerText ?? '',
                pageSize: document.querySelector('[data-page-size]')?.getAttribute('data-page-size'),
            })`),
      );
      expect(before.tag === "BUTTON", `the value is not an expandable control (${before.tag})`);
      expect(
        before.expanded === "false",
        `aria-expanded should start false, got ${before.expanded}`,
      );

      await page.evaluate(
        `document.querySelector('.parquet-viewer__selection-value').dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const opened = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__inspector')`,
        4000,
      );
      expect(opened, "the value panel never opened");
      // The panel is an in-flow sibling, so ResizeObserver -> session.fitPageSize updates the
      // pager on the following frame. Wait for that settled state instead of racing the first
      // paint (CI caught pageSize still at the old 21 while the panel DOM was already present).
      const repaged = await page.waitFor(
        `Number(document.querySelector('[data-page-size]')?.getAttribute('data-page-size') ?? 0) < ${Number(before.pageSize)}`,
        4000,
      );
      expect(repaged, "the in-flow detail panel never re-paged the table");

      const panel = json(
        await page.evaluate(`JSON.stringify((() => {
                    const body = document.querySelector('.parquet-viewer__inspector-body');
                    const rect = body?.getBoundingClientRect();
                    const detail = document.querySelector('.parquet-viewer__detail')?.getBoundingClientRect();
                    const wrap = document.querySelector('.parquet-viewer__table-wrap')?.getBoundingClientRect();
                    const footer = document.querySelector('.parquet-viewer__bottombar')?.getBoundingClientRect();
                    return {
                        name: document.querySelector('.parquet-viewer__inspector-name')?.innerText ?? null,
                        meta: document.querySelector('.parquet-viewer__inspector-meta')?.innerText ?? null,
                        text: body?.innerText ?? '',
                        height: rect ? Math.round(rect.height) : 0,
                        pageSize: document.querySelector('[data-page-size]')?.getAttribute('data-page-size'),
                        detailHeight: detail ? Math.round(detail.height) : 0,
                        detailTop: detail?.top ?? 0,
                        detailBottom: detail?.bottom ?? 0,
                        tableBottom: wrap?.bottom ?? 0,
                        footerTop: footer?.top ?? 0,
                    };
                })())`),
      );
      expect(
        panel.text.length > before.barText.length,
        `the panel shows no more than the bar (${panel.text.length} vs ${before.barText.length})`,
      );
      expect(panel.text.includes("\n"), "the formatted JSON is not wrapped over several lines");
      expect(panel.height > 20, `the panel body is only ${panel.height}px tall`);
      expect(
        /\d+\s*(chars|字符)/.test(panel.meta ?? ""),
        `no size in the meta line: ${panel.meta}`,
      );
      // The detail panel is now an in-flow split pane: opening it must shrink the table viewport
      // (so a screenful pager legitimately re-pages), never cover rows or the bottom bar.
      expect(
        Number(panel.pageSize) < Number(before.pageSize),
        `an in-flow detail should shrink the table viewport (${before.pageSize} → ${panel.pageSize})`,
      );
      expect(panel.detailHeight > 0, "the detail panel is missing its own measured box");
      expect(
        panel.tableBottom <= panel.detailTop + 1,
        `the table overlaps the detail panel (${panel.tableBottom} > ${panel.detailTop})`,
      );
      expect(
        panel.detailBottom <= panel.footerTop + 1,
        `the detail panel overlaps the bottom bar (${panel.detailBottom} > ${panel.footerTop})`,
      );

      // Formatted ⇄ raw: the raw form is one line, so the two are visibly different.
      await page.evaluate(
        `[...document.querySelectorAll('.parquet-viewer__inspector-actions button')][0].dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.waitFor(
        `!document.querySelector('.parquet-viewer__inspector-body')?.innerText.includes('\\n')`,
        4000,
      );

      // Escape collapses the panel and returns focus to the grid.
      await page.evaluate(
        `document.querySelector('.parquet-viewer__inspector-body').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`,
      );
      const closed = await page.waitFor(
        `!document.querySelector('.parquet-viewer__inspector')`,
        4000,
      );
      expect(closed, "Escape did not collapse the panel");

      // Reopen and leave the formatted body visible: this scenario supplies the documentation
      // screenshot, and a collapsed panel documents nothing.
      await page.evaluate(
        `document.querySelector('.parquet-viewer__selection-value')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const reopened = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__inspector')`,
        4000,
      );
      expect(reopened, "the value panel did not reopen");
      // The raw toggle from above is still on; switch back to Formatted.
      await page.evaluate(
        `[...document.querySelectorAll('.parquet-viewer__inspector-actions button')][0].dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const formattedAgain = await page.waitFor(
        `(document.querySelector('.parquet-viewer__inspector-body')?.innerText ?? '').includes('\\n')`,
        4000,
      );
      expect(formattedAgain, "the formatted body did not come back");

      return `panel ${panel.text.length} chars over ${panel.height}px, raw toggle, Escape closes`;
    },
  },
  {
    name: "parquet-inspector-json-string",
    async run({ page, base }) {
      // Hugging Face stores a whole object as a STRING; "Formatted" used to leave it as one
      // escaped line. It must parse it like the grid does, indent it, and colour the syntax.
      await openParquet(page, base, "?preview=1");
      const metaIndex = await page.evaluate(`(() => {
                const cells = [...(${ROWS}[0])?.children ?? []];
                return cells.findIndex((cell) => (cell.innerText ?? "").includes('"source"'));
            })()`);
      expect(metaIndex >= 0, `no meta_json cell found (index ${metaIndex})`);
      await page.evaluate(`(() => {
                const cell = ${firstRowCell(metaIndex)}.querySelector('.parquet-viewer__cell');
                cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const selected = await page.waitFor(
        `/meta_json · row 1/.test(document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '')`,
        4000,
      );
      expect(selected, "the JSON string cell never reached the inspector");
      await page.evaluate(
        `document.querySelector('.parquet-viewer__selection-value')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const opened = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__inspector')`,
        4000,
      );
      expect(opened, "the value panel never opened");

      const formatted = json(
        await page.evaluate(`JSON.stringify((() => {
                    const body = document.querySelector('.parquet-viewer__inspector-body');
                    const tokens = (type) => body?.querySelectorAll('.parquet-viewer__json-token--' + type).length ?? 0;
                    return {
                        text: body?.innerText ?? '',
                        keys: tokens('key'),
                        strings: tokens('string'),
                        numbers: tokens('number'),
                        booleans: tokens('boolean'),
                        spaces: tokens('space'),
                    };
                })())`),
      );
      expect(
        formatted.text.includes('{\n  "source": "hf"'),
        `the JSON string is not pretty-printed: ${JSON.stringify(formatted.text)}`,
      );
      expect(
        formatted.text.includes('"index": 0') && formatted.text.includes('"ok": true'),
        `the formatted body lost fields: ${JSON.stringify(formatted.text)}`,
      );
      expect(formatted.keys >= 3, `only ${formatted.keys} key tokens`);
      expect(
        formatted.strings >= 1 && formatted.numbers >= 1 && formatted.booleans >= 1,
        `missing syntax classes: ${JSON.stringify(formatted)}`,
      );
      expect(formatted.spaces >= 1, "indentation was not tokenized as whitespace");

      // Raw is the file's string (one escaped line), the opposite of the formatted view.
      await page.evaluate(
        `[...document.querySelectorAll('.parquet-viewer__inspector-actions button')][0].dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const raw = await page.waitFor(
        `!(document.querySelector('.parquet-viewer__inspector-body')?.innerText ?? '').includes('\\n')`,
        4000,
      );
      expect(raw, "the raw toggle still rendered a multi-line body");
      const rawText = await page.evaluate(
        `document.querySelector('.parquet-viewer__inspector-body')?.innerText ?? ''`,
      );
      expect(
        rawText.startsWith('"') && rawText.includes('\\"source\\"'),
        `the raw string form is not escaped: ${JSON.stringify(rawText)}`,
      );
      return "a JSON string is parsed, indented and syntax-coloured in Formatted";
    },
  },
  {
    name: "parquet-inspector-clears",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      await page.evaluate(`(() => {
                const cell = ${firstRowCell(2)}.querySelector('.parquet-viewer__cell');
                cell.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const inspected = await page.waitFor(
        `/name · row 1/.test(document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '')`,
      );
      expect(inspected, "selection never opened before the page change");
      await clickNextPage(page);
      const cleared = await page.evaluate(
        `!!document.querySelector('.parquet-viewer__selection-hint') && !document.querySelector('.parquet-viewer__selection-value')`,
      );
      expect(cleared, "selection survived a page change");
      return "selection cleared on page change";
    },
  },
  {
    name: "parquet-bool-cursor-jump",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const size = await pageSize(page);

      // Booleans split into true/false colours: false stops reading as a wall of accent.
      const boolState = json(
        await page.evaluate(`JSON.stringify({
                trues: document.querySelectorAll('.parquet-viewer__cell--bool-true').length,
                falses: document.querySelectorAll('.parquet-viewer__cell--bool-false').length,
                legacy: document.querySelectorAll('.parquet-viewer__cell--bool').length,
            })`),
      );
      expect(
        boolState.trues > 0 && boolState.falses > 0,
        `boolean cells not split into true/false: ${JSON.stringify(boolState)}`,
      );
      expect(boolState.legacy === 0, "the unsplit --bool class is still rendered");

      // Keyboard: focus the table area, arrow to a cell, Enter inspects it.
      const heightBefore = await page.evaluate(
        `document.querySelector('.parquet-table')?.getBoundingClientRect().height ?? 0`,
      );
      await page.evaluate(`(() => {
            const wrap = document.querySelector('.parquet-viewer__table-wrap');
            wrap.focus();
            const press = (key) => wrap.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
            // The first arrow lands on the first cell, so reaching name·row 2 takes two rights.
            press('ArrowRight');
            press('ArrowRight');
            press('ArrowDown');
        })()`);
      const cursorShown = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__cell--cursor')`,
      );
      expect(cursorShown, "keyboard cursor never appeared");
      const focused = await page.waitFor(
        `document.activeElement?.classList.contains('parquet-viewer__cell--cursor')`,
      );
      expect(focused, "cursor cell did not take focus");
      const focusState = json(
        await page.evaluate(`JSON.stringify({
                tabIndex: document.activeElement?.getAttribute('tabindex'),
                label: document.activeElement?.getAttribute('aria-label') ?? '',
                tabStops: document.querySelectorAll('.parquet-viewer__cell[tabindex="0"]').length,
            })`),
      );
      expect(focusState.tabIndex === "0", `cursor cell tabindex: ${focusState.tabIndex}`);
      expect(/name, row 2/.test(focusState.label), `cursor cell aria-label: ${focusState.label}`);
      expect(focusState.tabStops === 1, `roving tab stops: ${focusState.tabStops}`);
      await page.evaluate(
        `document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`,
      );
      const inspected = await page.waitFor(
        `/name · row 2/.test(document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '')`,
      );
      expect(inspected, "Enter did not select the cursor cell (name · row 2)");
      // The in-bar selection must not reflow the grid.
      const heightAfter = await page.evaluate(
        `document.querySelector('.parquet-table')?.getBoundingClientRect().height ?? 0`,
      );
      expect(
        heightBefore === heightAfter,
        `table reflowed when the inspector opened: ${heightBefore} -> ${heightAfter}`,
      );

      // Leaving the jump field is not a decision: typing a number and looking at the table used
      // to navigate away mid-edit. Only Enter (or Go) acts.
      const beforeBlur = await page.evaluate(
        `document.querySelector('.parquet-viewer__pager-info')?.innerText ?? ''`,
      );
      await page.evaluate(`(() => {
            const input = document.querySelector('.parquet-viewer__row-jump input');
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(input, '250');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            // blur() is a no-op on an element that is not focused, so focus first.
            input.focus();
            input.blur();
        })()`);
      await new Promise((resolve) => setTimeout(resolve, 400));
      const afterBlur = await page.evaluate(
        `document.querySelector('.parquet-viewer__pager-info')?.innerText ?? ''`,
      );
      expect(
        afterBlur === beforeBlur,
        `blurring the row field navigated: ${beforeBlur} -> ${afterBlur}`,
      );

      // The footer jump lands on the right page AND highlights the target row.
      await page.evaluate(`(() => {
            const input = document.querySelector('.parquet-viewer__row-jump input');
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(input, '123');
            input.dispatchEvent(new Event('input', { bubbles: true }));
            [...document.querySelectorAll('.parquet-viewer__pager-btn')]
                .find(b => b.textContent.trim() === 'Go')
                ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        })()`);
      const targeted = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__row--target')`,
        15000,
      );
      expect(targeted, "jump never highlighted the target row");
      const range = await page.evaluate(
        `document.querySelector('.parquet-viewer__pager-info')?.innerText ?? ''`,
      );
      const expectedJump = rangeOf(size, Math.floor(122 / size), 300);
      expect(range === expectedJump, `jump page range: ${range} (expected ${expectedJump})`);
      return "bool split + keyboard cursor + in-bar selection + target row";
    },
  },
  {
    name: "parquet-search",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const size = await pageSize(page);
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__find-input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'service-c-54');
                input.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('.parquet-viewer__find-btn')
                    .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const done = await page.waitFor(
        `document.querySelector('.parquet-viewer__find-count')?.innerText === '1 of 1'`,
        15000,
      );
      expect(done, "whole-file search did not report a match");
      // The count renders as soon as the scan finishes, but the match sits on another page:
      // the jump is a page load, so the highlighted cell arrives one read later. Waiting for
      // the count alone raced that load (the scan got fast enough for the count to win).
      const highlighted = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__hit').length > 0`,
        15000,
      );
      expect(highlighted, "the matched cell never got highlighted");
      // The fake host speaks the real wire shape: matching row indexes, the first matching
      // column per row, and rowCount/scanned/capped/cancelled for the whole file. `service-c-54`
      // is the name of 0-based row 54, in column 1.
      const reply = json(
        await page.evaluate(`JSON.stringify((() => {
                const replies = window.__bridge.deliveredOf('parquetSearchData');
                const last = replies[replies.length - 1]?.content ?? null;
                return last
                    ? { rows: last.rows, columns: last.columns, rowCount: last.rowCount, capped: last.capped, cancelled: last.cancelled, scanned: last.scanned }
                    : null;
            })())`),
      );
      expect(reply !== null, "no parquetSearchData reply reached the webview");
      expect(
        JSON.stringify(reply.rows) === JSON.stringify([54]) &&
          JSON.stringify(reply.columns) === JSON.stringify([1]),
        `service-c-54 should hit row 54 in the name column: ${JSON.stringify(reply)}`,
      );
      expect(
        reply.rowCount === 300 &&
          reply.scanned === 300 &&
          reply.capped === false &&
          reply.cancelled === false,
        `search totals do not describe mixed.parquet: ${JSON.stringify(reply)}`,
      );
      const state = json(
        await page.evaluate(`JSON.stringify({
                count: document.querySelector('.parquet-viewer__find-count')?.innerText ?? null,
                hits: document.querySelectorAll('.parquet-viewer__hit').length,
                rows: document.querySelectorAll('.parquet-viewer__row--match').length,
                range: document.querySelector('.parquet-viewer__pager-info')?.innerText ?? null,
            })`),
      );
      expect(state.count === "1 of 1", `unexpected match count: ${state.count}`);
      expect(state.hits > 0, "matched cell was not highlighted");
      expect(state.rows === 1, `expected 1 marked row, got ${state.rows}`);
      expect(
        state.range === rangeOf(size, Math.floor(53 / size), 300),
        `did not jump to the match page: ${state.range}`,
      );
      // A hit must not look like a schema click: the column scrolls into view, but the tint
      // that means "you picked this field" stays off.
      const sloppy = await page.evaluate(
        `document.querySelectorAll('.parquet-viewer__column--active').length`,
      );
      expect(sloppy === 0, `a search left ${sloppy} schema-selected column(s)`);
      // Geometry that only exists when the row-level rules reach the virtual body. The body
      // renders div `.ant-table-cell`s, so a `tr > td` rule is silently dead there: stripes,
      // the 6px cell padding and the match tint all vanished without a single failing test.
      const geometry = json(
        await page.evaluate(`JSON.stringify((() => {
                const rows = [...document.querySelectorAll('.ant-table-tbody-virtual-holder-inner > *')];
                // Composite alpha: a tint that resolves to rgba(…, 0.06) is invisible even when
                // its raw channels look far from the background.
                const nums = (value) => (value.match(/[\\d.]+/g) ?? []).map(Number);
                const composite = (fg, under) => {
                    const alpha = fg.length > 3 ? fg[3] : 1;
                    return [0, 1, 2].map((i) => Math.round(fg[i] * alpha + under[i] * (1 - alpha)));
                };
                const bg = (row) => {
                    const cell = row ? (row.querySelector('.ant-table-cell') ?? row) : null;
                    if (!cell) return null;
                    const fg = nums(getComputedStyle(cell).backgroundColor);
                    if (fg.length < 3) return null;
                    let node = cell.parentElement;
                    let under = null;
                    while (node) {
                        const candidate = nums(getComputedStyle(node).backgroundColor);
                        if (candidate.length >= 3 && (candidate.length === 3 || candidate[3] >= 0.5)) {
                            under = candidate.slice(0, 3);
                            break;
                        }
                        node = node.parentElement;
                    }
                    return composite(fg, under ?? [255, 255, 255]);
                };
                const base = rows.find((row) => !/row--(alt|match|target)/.test(row.className));
                const alt = rows.find((row) => /row--alt/.test(row.className));
                const match = document.querySelector('.parquet-viewer__row--match');
                const cell = document.querySelector('.ant-table-tbody-virtual .ant-table-cell');
                const style = cell ? getComputedStyle(cell) : null;
                return {
                    rows: rows.length,
                    height: rows[0] ? rows[0].getBoundingClientRect().height : 0,
                    border: style ? style.borderBottomWidth : null,
                    padding: style ? style.paddingTop : null,
                    base: bg(base), alt: bg(alt), match: bg(match),
                };
            })())`),
      );
      expect(geometry.rows > 0, "the virtual body rendered no rows");
      expect(geometry.height >= 33 && geometry.height <= 35, `row height: ${geometry.height}px`);
      expect(geometry.border === "0px", `row separators came back: ${geometry.border}`);
      expect(geometry.padding === "6px", `cell padding: ${geometry.padding}`);
      expect(
        geometry.alt && geometry.base && geometry.alt !== geometry.base,
        "alternate rows are not tinted",
      );
      expect(
        geometry.match && geometry.base && geometry.match !== geometry.base,
        "the matched row has no tint",
      );
      // The tint's *strength* is not gated: measuring it means resolving antd's layered
      // backgrounds, and the walk-up produced [0,0,0] for the matched row — an unreliable number
      // is worse than none. The colour is chosen for legibility and checked in the screenshot;
      // only the fact that the row is tinted differently is asserted above.
      // Enter follows VS Code's own find: it walks the hits. Re-running the scan is Ctrl+Enter
      // and the button, so a multi-hit query gives the semantics something to observe.
      // Setting the value and clicking in one go raced React: the button's handler closed over
      // the previous render's query. Commit the text first, then act on it.
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__find-input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'service-');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      const typed = await page.waitFor(
        `(document.querySelector('.parquet-viewer__find-count')?.innerText ?? '').includes('Press Enter')`,
        4000,
      );
      expect(typed, "the new query never reached the field");
      await page.evaluate(`document.querySelector('.parquet-viewer__find-btn')
                .dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
      const many = await page.waitFor(
        `/^1 of 300$/.test((document.querySelector('.parquet-viewer__find-count')?.innerText ?? '').trim())`,
        15000,
      );
      expect(many, "a multi-hit scan did not report its position");
      const readPosition = () =>
        page.evaluate(
          `(document.querySelector('.parquet-viewer__find-count')?.innerText ?? '').trim()`,
        );
      const before = await readPosition();
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__find-input');
                input.focus();
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            })()`);
      // The step is the thing being tested, not which page it landed on: a hit on the next page
      // and a hit ten rows down are both "it moved".
      const stepped = await page.waitFor(
        `${JSON.stringify(before)} !== ${JSON.stringify("")} && (() => {
                const now = (document.querySelector('.parquet-viewer__find-count')?.innerText ?? '').trim();
                return now !== ${JSON.stringify(before)} && / of 300$/.test(now);
            })()`,
        15000,
      );
      expect(stepped, `Enter did not step to the next hit (still ${before})`);
      // "N of M" has to move with the jump: a bare total left the reader guessing where they were.
      const position = await page.evaluate(
        `(document.querySelector('.parquet-viewer__find-count')?.innerText ?? '').trim()`,
      );
      expect(
        /^\d+ of 300$/.test(position) && position !== "1 of 300",
        `the match position did not advance: ${position}`,
      );
      // A scan that finds nothing is an answer, and the bar has to say so: previously the
      // whole state block was gated on `matchRows.size > 0`, so zero hits looked identical
      // to "you never searched".
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__find-input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'no-such-value-anywhere');
                input.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('.parquet-viewer__find-btn')
                    .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const nothing = await page.waitFor(
        `(document.querySelector('.parquet-viewer__find-count')?.innerText ?? '') === '0 matches'`,
        15000,
      );
      expect(nothing, "a scan with no hits left the bar blank");
      const stillMarked = await page.evaluate(
        `document.querySelectorAll('.parquet-viewer__row--match').length`,
      );
      expect(stillMarked === 0, `${stillMarked} row(s) stayed marked after an empty scan`);
      // Editing the text invalidates the result set: a count that no longer matches the box is a
      // lie, and Enter used to act on it — jumping to a hit of the previous needle.
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__find-input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'service-c-54x');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      const cleared = await page.waitFor(
        `!/\\d+ of \\d+/.test(document.querySelector('.parquet-viewer__find-count')?.innerText ?? '')`,
        4000,
      );
      expect(cleared, "the old match count survived a new query");
      const hint = await page.evaluate(
        `(document.querySelector('.parquet-viewer__find-count')?.innerText ?? '').trim()`,
      );
      expect(
        /Press Enter/.test(hint),
        `a query with no results yet should say what Enter does, not "${hint}"`,
      );
      const stale = await page.evaluate(
        `document.querySelectorAll('.parquet-viewer__row--match').length`,
      );
      expect(stale === 0, `${stale} row(s) stayed marked for the old query`);
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__find-input');
                input.focus();
                input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            })()`);
      const reSearched = await page.waitFor(
        `(document.querySelector('.parquet-viewer__find-count')?.innerText ?? '') === '0 matches'`,
        15000,
      );
      expect(reSearched, "Enter did not search the edited text");
      // End on a hit: this scenario also produces the documentation screenshot, and a picture
      // of "0 matches" is not what the README is trying to show.
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__find-input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'service-c-54');
                input.dispatchEvent(new Event('input', { bubbles: true }));
                document.querySelector('.parquet-viewer__find-btn')
                    .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const again = await page.waitFor(
        `document.querySelector('.parquet-viewer__find-count')?.innerText === '1 of 1'`,
        15000,
      );
      expect(again, "re-running the first query did not restore its hit");
      return `${state.count} at ${state.range}, ${geometry.height}px rows, Enter steps past ${before}, empty scan says 0`;
    },
  },
  {
    name: "parquet-pinned-column",
    async run({ page, base }) {
      await openParquet(page, base, "?wide=1");
      const clickField = (name) =>
        page.evaluate(`(() => {
          [...document.querySelectorAll('.parquet-viewer__list-item')]
            .find((item) => item.dataset.column === ${JSON.stringify(name)})?.click();
        })()`);
      await clickField("field_20");
      await page.waitFor(`document.querySelectorAll('.parquet-viewer__column--active').length > 0`);
      const initial = json(
        await page.evaluate(`JSON.stringify({
          pinned: document.querySelectorAll('.parquet-viewer__column--pinned').length,
          pinIcon: document.querySelectorAll('.parquet-viewer__pin-indicator').length,
        })`),
      );
      expect(initial.pinned === 0, "selecting a column pinned it before it left the viewport");
      expect(initial.pinIcon === 0, "the pin icon appeared before the column was pinned");

      // A cell click changes the tint/inspection, never the pin.
      await page.evaluate(`(() => {
        const cell = document.querySelector('.ant-table-tbody-virtual .ant-table-cell[data-col-position="5"] .parquet-viewer__cell');
        cell?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      const afterCell = await page.evaluate(
        `document.querySelectorAll('.parquet-viewer__column--pinned').length`,
      );
      expect(afterCell === 0, `a cell click pinned ${afterCell} column(s)`);

      await clickField("field_20");
      await page.waitFor(
        `document.querySelector('.parquet-viewer__list-item--active[data-column="field_20"]') !== null`,
      );
      await page.sleep(900);
      const box = json(
        await page.evaluate(`(() => {
          const wrap = document.querySelector('.parquet-viewer__table-wrap');
          const rect = wrap?.getBoundingClientRect();
          const view = wrap?.querySelector('.ant-table-tbody-virtual')?.getBoundingClientRect();
          return JSON.stringify({ x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), left: view?.left, right: view?.right });
        })()`),
      );
      await page.wheel(3000, 0, box.x, box.y);
      const pinnedStart = await page.waitFor(
        `!!document.querySelector('.ant-table-tbody-virtual .parquet-viewer__column--pinned.ant-table-cell-fix-start')`,
        6000,
      );
      expect(pinnedStart, "scrolling right did not pin the selected column to the left edge");
      const start = json(
        await page.evaluate(`(() => {
          const cell = document.querySelector('.ant-table-tbody-virtual .parquet-viewer__column--pinned.ant-table-cell-fix-start');
          const header = document.querySelector('.ant-table-header .parquet-viewer__column--pinned.ant-table-cell-fix-start');
          const view = document.querySelector('.ant-table-tbody-virtual')?.getBoundingClientRect();
          const rect = cell?.getBoundingClientRect();
          return JSON.stringify({
            body: rect ? { left: Math.round(rect.left), right: Math.round(rect.right) } : null,
            header: !!header,
            viewLeft: view ? Math.round(view.left) : null,
            viewRight: view ? Math.round(view.right) : null,
            icon: document.querySelectorAll('.parquet-viewer__pin-indicator').length,
            bodyFixed: document.querySelectorAll('.ant-table-tbody-virtual .ant-table-cell-fix-start').length,
          });
        })()`),
      );
      expect(start.icon >= 1, "the pinned header has no pin indicator");
      expect(
        start.body &&
          start.body.left <= start.viewLeft + 72 &&
          start.body.left >= start.viewLeft - 2,
        `pinned-left column is at ${JSON.stringify(start.body)} inside ${start.viewLeft}..${start.viewRight}`,
      );
      expect(start.header, "the header did not pin with the body");
      expect(start.bodyFixed >= 1, "no body cell carries antd's fix-start class");

      // Alternating-row stripes must not repaint the selected column. Measure with the
      // pointer outside the grid so the hover layer is not part of the comparison.
      await page.moveMouse(10, 10);
      await page.sleep(180);
      const tint = json(
        await page.evaluate(`(() => {
          const cells = [...document.querySelectorAll(
            '.ant-table-tbody-virtual .ant-table-cell.parquet-viewer__column--pinned.parquet-viewer__column--active'
          )];
          return JSON.stringify(cells.map((cell) => ({
            row: cell.parentElement?.className ?? '',
            bg: getComputedStyle(cell).backgroundColor,
          })));
        })()`),
      );
      const backgrounds = [...new Set(tint.map((cell) => cell.bg))];
      expect(
        backgrounds.length === 1,
        `the pinned highlight is covered by row stripes: ${JSON.stringify(tint.slice(0, 6))}`,
      );

      // Coming back far enough releases the pin and returns the column to its normal slot.
      await page.wheel(-2600, 0, box.x, box.y);
      const released = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__column--pinned').length === 0`,
        4000,
      );
      const releaseDiag = await page.evaluate(`(() => {
        const wrap = document.querySelector('.parquet-viewer__table-wrap');
        const inner = wrap?.querySelector('.ant-table-tbody-virtual-holder-inner');
        const cell = document.querySelector('.ant-table-tbody-virtual .parquet-viewer__column--active');
        const view = document.querySelector('.ant-table-tbody-virtual')?.getBoundingClientRect();
        return JSON.stringify({
          offset: inner ? Math.round(wrap.getBoundingClientRect().left - inner.getBoundingClientRect().left) : null,
          cls: cell?.className ?? null,
          cell: cell ? (({ left, right }) => ({ left: Math.round(left), right: Math.round(right) }))(cell.getBoundingClientRect()) : null,
          view: view ? { left: Math.round(view.left), right: Math.round(view.right) } : null,
        });
      })()`);
      expect(
        released,
        `scrolling the column back into view did not release the pin: ${releaseDiag}`,
      );
      const visible = await page.evaluate(`(() => {
        const cell = document.querySelector('.ant-table-tbody-virtual .parquet-viewer__column--active');
        const view = document.querySelector('.ant-table-tbody-virtual')?.getBoundingClientRect();
        const rect = cell?.getBoundingClientRect();
        return !!rect && !!view && rect.left > view.left && rect.right < view.right;
      })()`);
      expect(visible, "the released column is not fully inside the viewport");

      await page.wheel(-5000, 0, box.x, box.y);
      const pinnedEnd = await page.waitFor(
        `!!document.querySelector('.ant-table-tbody-virtual .parquet-viewer__column--pinned.ant-table-cell-fix-end')`,
        6000,
      );
      expect(pinnedEnd, "scrolling back past the column did not pin it to the right edge");
      const end = json(
        await page.evaluate(`(() => {
          const cell = document.querySelector('.ant-table-tbody-virtual .parquet-viewer__column--pinned.ant-table-cell-fix-end');
          const view = document.querySelector('.ant-table-tbody-virtual')?.getBoundingClientRect();
          const rect = cell?.getBoundingClientRect();
          return JSON.stringify({ right: rect ? Math.round(rect.right) : null, viewRight: view ? Math.round(view.right) : null });
        })()`),
      );
      expect(
        end.right !== null && end.right <= end.viewRight + 2 && end.right >= end.viewRight - 72,
        `pinned-right column is at ${end.right}, viewport right is ${end.viewRight}`,
      );

      await clickField("field_20");
      const unpinned = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__column--pinned').length === 0`,
        3000,
      );
      expect(unpinned, "clicking the field again did not unpin the column");
      // Leave the documentation screenshot in the state the scenario is about.
      await clickField("field_20");
      await page.waitFor(
        `document.querySelector('.parquet-viewer__list-item--active[data-column="field_20"]') !== null`,
      );
      await page.sleep(700);
      await page.wheel(3000, 0, box.x, box.y);
      await page.waitFor(
        `!!document.querySelector('.ant-table-tbody-virtual .parquet-viewer__column--pinned.ant-table-cell-fix-start')`,
        6000,
      );
      return `pinned left at ${start.body.left}px and right at ${end.right}px; cell clicks never pin`;
    },
  },
  {
    name: "parquet-column-visibility",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const ctrlClick = (name) =>
        page.evaluate(`(() => {
          const item = [...document.querySelectorAll('.parquet-viewer__list-item')]
            .find((button) => button.dataset.column === ${JSON.stringify(name)});
          item?.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
        })()`);
      await ctrlClick("name");
      await ctrlClick("score");
      const picked = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-item[data-selected="true"]').length === 2`,
      );
      expect(picked, "Ctrl-click did not select two schema fields");
      await page.evaluate(
        `document.querySelector('.parquet-viewer__only-selected')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const filtered = await page.waitFor(`(() => {
        const headers = document.querySelectorAll('.ant-table-header th[aria-colindex]').length;
        const grid = document.querySelector('.parquet-viewer__table-wrap')?.getAttribute('aria-colcount');
        return headers === 3 && grid === '3';
      })()`);
      expect(filtered, "only-selected did not reduce the table to the two checked columns");
      const dimmed = await page.evaluate(
        `document.querySelectorAll('.parquet-viewer__list-item--dimmed').length`,
      );
      expect(dimmed === 2, `expected 2 dimmed fields, got ${dimmed}`);

      // Clicking a hidden field brings it back: the user asked for that column, not for a
      // selected-only dead end.
      await page.evaluate(`(() => {
        [...document.querySelectorAll('.parquet-viewer__list-item')]
          .find((item) => item.dataset.column === 'id')?.click();
      })()`);
      const restored = await page.waitFor(
        `document.querySelectorAll('.ant-table-header th[aria-colindex]').length === 4`,
        3000,
      );
      expect(restored, "clicking a hidden field did not add it back to the table");

      await page.evaluate(
        `document.querySelector('.parquet-viewer__clear-selection')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const all = await page.waitFor(
        `document.querySelectorAll('.ant-table-header th[aria-colindex]').length === 5`,
        3000,
      );
      expect(all, "clearing the selection did not restore every column");

      // The same selection loop without a mouse: Space toggles, ArrowDown moves the schema
      // cursor, Shift+Space extends from the anchor. aria-selected now means "picked for Only
      // selected" while the active column is aria-current, so the two concepts stay distinct.
      await page.evaluate(`(() => {
        const items = [...document.querySelectorAll('.parquet-viewer__list-item')];
        items[0].focus();
        items[0].dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
      })()`);
      const spacePicked = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-item[data-selected="true"]').length === 1 &&
          document.querySelector('.parquet-viewer__list-item[data-selected="true"]')?.getAttribute('aria-selected') === 'true'`,
        2000,
      );
      expect(spacePicked, "Space did not toggle the focused field into the picked set");
      await page.evaluate(`(() => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      })()`);
      await page.sleep(80);
      await page.evaluate(`(() => {
        document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', shiftKey: true, bubbles: true }));
      })()`);
      const shiftPicked = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-item[data-selected="true"]').length === 2 &&
          document.querySelectorAll('.parquet-viewer__list-item[aria-current="true"]').length === 1`,
        2000,
      );
      expect(shiftPicked, "Shift+Space did not extend the keyboard selection");
      await page.evaluate(
        `document.querySelector('.parquet-viewer__only-selected')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(
          `document.querySelectorAll('.ant-table-header th[aria-colindex]').length === 3 &&
            document.querySelector('.parquet-viewer__table-wrap')?.getAttribute('aria-colcount') === '3'`,
          3000,
        ),
        "keyboard-only selection did not drive Only selected",
      );
      await page.evaluate(`(() => {
        const wrap = document.querySelector('.parquet-viewer__table-wrap');
        wrap.focus();
        const press = (key) => wrap.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
        // From a cold start: land on the first visible column, walk to the second, then stop
        // instead of moving into the hidden original column 2.
        press('ArrowRight');
        press('ArrowRight');
        press('ArrowRight');
      })()`);
      expect(
        await page.waitFor(`document.activeElement?.getAttribute('data-cell') === '0:1'`, 3000),
        "horizontal keyboard cursor walked into a hidden column",
      );
      await page.evaluate(
        `document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`,
      );
      expect(
        await page.waitFor(
          `/name · row 1/.test(document.querySelector('.parquet-viewer__selection-label')?.innerText ?? '')`,
          3000,
        ),
        "Enter in Only selected inspected a hidden or wrong column",
      );
      await page.evaluate(
        `document.querySelector('.parquet-viewer__clear-selection')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(
          `document.querySelectorAll('.ant-table-header th[aria-colindex]').length === 5`,
          3000,
        ),
        "clearing the keyboard-only selection did not restore every column",
      );

      // Per-file persistence is deliberate: re-open the same document and the view returns.
      await ctrlClick("name");
      await page.evaluate(
        `document.querySelector('.parquet-viewer__only-selected')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.waitFor(
        `document.querySelectorAll('.ant-table-header th[aria-colindex]').length === 2`,
      );
      await page.navigate(`${base}/harness-parquet?mixed=1`);
      const persisted = await page.waitFor(
        `document.querySelectorAll('.ant-table-header th[aria-colindex]').length === 2`,
        5000,
      );
      expect(persisted, "the checked column view was not restored for this document");
      return "Ctrl-select, only-selected, hidden-column click and per-document restore";
    },
  },
  {
    name: "parquet-search-scope",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      // Hide `name`, where the query matches, behind the id-only view.
      await page.evaluate(`(() => {
        [...document.querySelectorAll('.parquet-viewer__list-item')]
          .find((item) => item.dataset.column === 'id')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      })()`);
      await page.evaluate(
        `document.querySelector('.parquet-viewer__only-selected')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.waitFor(
        `document.querySelectorAll('.ant-table-header th[aria-colindex]').length === 2`,
      );

      const search = async (scope, needle) => {
        await page.evaluate(`(() => {
          const select = document.querySelector('.parquet-viewer__scope-select');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set;
          setter.call(select, ${JSON.stringify(scope)});
          select.dispatchEvent(new Event('change', { bubbles: true }));
          const input = document.querySelector('.parquet-viewer__find-input');
          const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setValue.call(input, ${JSON.stringify(needle)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
          document.querySelector('.parquet-viewer__find-btn')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        })()`);
      };
      await search("all", "service-a");
      const hidden = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__hidden-hit') && /\\d+ hidden/.test(document.querySelector('.parquet-viewer__hidden-hit')?.innerText ?? '')`,
        8000,
      );
      expect(hidden, "a hit in the hidden `name` column was not reported");
      const allCount = await page.evaluate(
        `document.querySelector('.parquet-viewer__find-count')?.innerText ?? ''`,
      );
      expect(!/^0 /.test(allCount), `all-columns search missed the hidden hit (${allCount})`);

      await search("visible", "service-a");
      const visibleEmpty = await page.waitFor(
        `(document.querySelector('.parquet-viewer__find-count')?.innerText ?? '') === '0 matches'`,
        8000,
      );
      expect(visibleEmpty, "visible-columns search still reported hits from the hidden column");
      const gone = await page.evaluate(
        `document.querySelectorAll('.parquet-viewer__hidden-hit').length`,
      );
      expect(gone === 0, "hidden-hit notice survived a visible-only search");

      await search("all", "service-a");
      await page.waitFor(`!!document.querySelector('.parquet-viewer__hidden-hit')`, 8000);
      await page.evaluate(
        `document.querySelector('.parquet-viewer__hidden-hit')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const revealed = await page.waitFor(
        `document.querySelectorAll('.ant-table-header th[aria-colindex]').length === 3`,
        3000,
      );
      expect(revealed, "the hidden-hit action did not reveal the matched column");
      return `all-columns counted ${allCount}, visible-only found 0, reveal restored name`;
    },
  },
  {
    name: "parquet-search-highlight",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      await page.evaluate(`(() => {
        const input = document.querySelector('.parquet-viewer__find-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'service-c-54');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.parquet-viewer__find-btn')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      const highlighted = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__hit').length > 0`,
        15000,
      );
      expect(highlighted, "the hit text was not marked");
      const state = json(
        await page.evaluate(`(() => {
          const mark = document.querySelector('.parquet-viewer__hit');
          const hitHeader = document.querySelector('.ant-table-header th.parquet-viewer__column--hit');
          const hitCell = document.querySelector('.ant-table-tbody-virtual .parquet-viewer__column--hit');
          const matchRow = document.querySelector('.ant-table-tbody-virtual .parquet-viewer__row--match');
          const indexCell = matchRow?.querySelector('.parquet-viewer__index-cell');
          const style = mark ? getComputedStyle(mark) : null;
          return JSON.stringify({
            markBackground: style?.backgroundColor ?? null,
            markColor: style?.color ?? null,
            hitDot: document.querySelectorAll('.parquet-viewer__hit-dot').length,
            headerHit: !!hitHeader,
            bodyHit: !!hitCell,
            rowMatch: !!matchRow,
            rowAccent: indexCell ? getComputedStyle(indexCell).boxShadow : null,
            scope: document.querySelector('.parquet-viewer__scope-select')?.value ?? null,
          });
        })()`),
      );
      expect(state.markBackground !== "rgba(0, 0, 0, 0)", "the hit mark is transparent");
      expect(state.markBackground !== null, "the hit mark has no background");
      expect(state.headerHit, "the matched column header was not highlighted");
      expect(state.bodyHit, "the matched column body was not highlighted");
      expect(state.rowMatch, "the matched row lost its row highlight");
      expect(state.rowAccent !== "none", "the matched row has no left accent");
      expect(state.hitDot >= 1, "the matched column header has no hit dot");
      expect(
        state.scope === "all",
        `the scope selector did not start on all columns (${state.scope})`,
      );

      await page.moveMouse(10, 10);
      await page.sleep(180);
      const tints = json(
        await page.evaluate(`(() => {
          const cells = [...document.querySelectorAll(
            '.ant-table-tbody-virtual .ant-table-cell.parquet-viewer__column--hit'
          )].filter((cell) => {
            const row = cell.closest('.ant-table-row');
            return row && !row.classList.contains('parquet-viewer__row--match')
              && !row.classList.contains('parquet-viewer__row--target');
          });
          return JSON.stringify([...new Set(cells.map((cell) => getComputedStyle(cell).backgroundColor))]);
        })()`),
      );
      expect(
        tints.length === 1,
        `the matched-column tint is repainted by alternating rows: ${JSON.stringify(tints)}`,
      );
      return `mark ${state.markBackground} on ${state.markColor}, column header/body and row accent all present`;
    },
  },
  {
    name: "parquet-find-rules",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const initial = json(
        await page.evaluate(`JSON.stringify({
          bar: !!document.querySelector('.parquet-viewer__filterbar'),
          scopeButtons: document.querySelectorAll('[data-filter-scope]').length,
          toggle: document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') ?? null,
        })`),
      );
      expect(!initial.bar, "the filter rules builder is permanently visible");
      expect(initial.scopeButtons === 0, "the removed page/file scope switch is back");
      expect(initial.toggle === "false", `Only matching rows starts as ${initial.toggle}`);

      await page.evaluate(
        `document.querySelector('th[data-col-position="1"] .parquet-viewer__header-filter')?.click()`,
      );
      await page.sleep(80);
      const opened = json(
        await page.evaluate(`JSON.stringify({
          bar: !!document.querySelector('.parquet-viewer__filterbar'),
          column: document.querySelector('.parquet-viewer__filter-column')?.value ?? null,
          focused: document.activeElement?.classList.contains('parquet-viewer__filter-input') ?? false,
        })`),
      );
      expect(opened.bar, "the header funnel did not open the rules builder");
      expect(opened.column === "name", `header funnel selected ${opened.column}`);
      expect(opened.focused, "header funnel did not focus the contains input");
      await page.evaluate(`(() => {
        const input = document.querySelector('.parquet-viewer__filter-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'service-a-0');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await page.sleep(60);
      await page.evaluate(
        `document.querySelector('.parquet-viewer__filter-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`,
      );
      const filtered = await page.waitFor(
        `/1 matching rows in the whole file/.test(document.querySelector('.parquet-viewer__filter-summary')?.innerText ?? '') &&
          document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'true'`,
        6000,
      );
      expect(
        filtered,
        "the rule did not return one whole-file match and turn Only matching rows on",
      );
      const state = json(
        await page.evaluate(`JSON.stringify((() => {
          const rows = [...document.querySelectorAll('.parquet-table .ant-table-row')];
          return {
            rows: rows.length,
            index: rows[0]?.children[0]?.innerText ?? null,
            name: rows[0]?.children[2]?.innerText ?? null,
            chips: [...document.querySelectorAll('.parquet-viewer__filter-chip')].length,
            headerActive: !!document.querySelector('th[data-col-position="1"] .parquet-viewer__header-filter--active'),
          };
        })())`),
      );
      expect(state.rows === 1, `filtered table rendered ${state.rows} rows`);
      expect(state.index === "1", `filtered row number is ${state.index}`);
      expect(state.name === "service-a-0", `filtered row name is ${state.name}`);
      expect(state.chips === 1, `filter chip count is ${state.chips}`);
      expect(state.headerActive, "the filtered column header has no active funnel state");

      await page.evaluate(`(() => {
        const select = document.querySelector('.parquet-viewer__filter-column');
        select.value = 'active';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const operator = document.querySelector('.parquet-viewer__filter-operator');
        operator.value = 'equals';
        operator.dispatchEvent(new Event('change', { bubbles: true }));
        const input = document.querySelector('.parquet-viewer__filter-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'true');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await page.sleep(60);
      await page.evaluate(`document.querySelector('.parquet-viewer__filter-add')?.click()`);
      const anded = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__filter-chip').length === 2 && /1 matching rows in the whole file/.test(document.querySelector('.parquet-viewer__filter-summary')?.innerText ?? '')`,
        6000,
      );
      expect(anded, "second column rule did not AND with the first");

      await page.evaluate(`(() => {
        const chip = [...document.querySelectorAll('.parquet-viewer__filter-chip')]
          .find((candidate) => candidate.innerText.includes('active'));
        chip?.querySelector('button')?.click();
      })()`);
      const removed = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__filter-chip').length === 1`,
        4000,
      );
      expect(removed, "removing one rule chip did not work");

      await page.evaluate(`(() => {
        const input = document.querySelector('.parquet-viewer__filter-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'service-zzz');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await page.sleep(60);
      await page.evaluate(`document.querySelector('.parquet-viewer__filter-add')?.click()`);
      const noMatch = await page.waitFor(
        `/0 matching rows in the whole file/.test(document.querySelector('.parquet-viewer__filter-summary')?.innerText ?? '') &&
          /No rows in the file match the filters\\./.test(document.querySelector('.parquet-viewer__no-rows--filtered')?.innerText ?? '')`,
        8000,
      );
      expect(noMatch, "a zero-match rules filter did not show the whole-file empty state");
      expect(
        (await page.evaluate(
          `document.querySelectorAll('.parquet-table .ant-table-row').length`,
        )) === 0,
        "a zero-match rules filter still rendered rows",
      );

      // A row jump cannot show a hidden row: it clears the rules WITH a visible receipt and
      // closes the builder, rather than silently discarding conditions (ADR-0049).
      await page.evaluate(`(() => {
        const input = document.querySelector('.parquet-viewer__row-jump input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, '50');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      const clearedByJump = await page.waitFor(
        `document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'false' &&
          !document.querySelector('.parquet-viewer__filterbar') &&
          document.querySelectorAll('.parquet-table .ant-table-row').length > 0 &&
          (document.body.innerText.includes('Row filters cleared to show the target row.') ||
            document.querySelector('.ant-message')?.innerText?.includes('cleared') === true)`,
        6000,
      );
      expect(clearedByJump, "row jump did not visibly clear the rule filter");

      // A search jump has the same conflict: a hidden target row must not be navigated to in
      // silence. Rebuilding a zero-match rule and then searching makes the search clear the
      // rules with a visible receipt and turn Only matching rows off.
      await page.evaluate(`document.querySelector('[data-filter-rules]')?.click()`);
      expect(
        await page.waitFor(`!!document.querySelector('.parquet-viewer__filterbar')`, 2000),
        "the rules builder did not reopen from the top bar",
      );
      await page.evaluate(`(() => {
        const select = document.querySelector('.parquet-viewer__filter-column');
        select.value = 'name';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        const input = document.querySelector('.parquet-viewer__filter-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'service-zzz');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.parquet-viewer__filter-add')?.click();
      })()`);
      expect(
        await page.waitFor(
          `document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'true' &&
            /0 matching rows in the whole file/.test(document.querySelector('.parquet-viewer__filter-summary')?.innerText ?? '')`,
          6000,
        ),
        "the rebuilt zero-match rule did not turn filtering on",
      );
      await page.evaluate(`(() => {
        const input = document.querySelector('.parquet-viewer__find-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'service-a-');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.parquet-viewer__find-btn')?.click();
      })()`);
      expect(
        await page.waitFor(
          `document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'false' &&
            !document.querySelector('.parquet-viewer__filterbar') &&
            /1 of 12/.test(document.querySelector('.parquet-viewer__find-state')?.innerText ?? '') &&
            document.querySelectorAll('.parquet-table .ant-table-row').length > 0`,
          8000,
        ),
        "a search jump did not visibly clear the hiding rule filter",
      );
      return "rules open on demand, AND across columns with whole-file counts, empty state, and explicit clear receipt on row jump and search jump";
    },
  },
  {
    name: "parquet-worker-decode",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const workers = page.workers().map((worker) => worker.url());
      const decodeWorker = workers.find((url) => url.includes("parquetWorker"));
      expect(
        !!decodeWorker,
        `row decoding did not start a parquet worker; page workers: ${workers.join(", ") || "none"}`,
      );
      return `row decoding runs in ${decodeWorker}`;
    },
  },
  {
    name: "parquet-find-only-matching-rows",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const size = await pageSize(page);
      expect(size > 2, `page size is ${size}`);
      const expectedMatches = 12; // service-a-0, -26, ... -286
      const expectedPages = new Set(
        Array.from({ length: expectedMatches }, (_, index) => Math.floor((index * 26) / size)),
      ).size;

      await page.evaluate(`(() => {
        const input = document.querySelector('.parquet-viewer__find-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'service-a-');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      expect(
        await page.waitFor(
          `document.querySelector('[data-only-matching-rows]')?.disabled === false`,
          2000,
        ),
        "Only matching rows stayed disabled after typing a query",
      );
      await page.evaluate(`document.querySelector('[data-only-matching-rows]')?.click()`);
      expect(
        await page.waitFor(
          `document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'true'`,
          2000,
        ),
        "Only matching rows did not press",
      );
      expect(
        await page.waitFor(
          `document.querySelector('.parquet-viewer__pager-page')?.innerText === 'Page 1 of ${expectedPages}' &&
            /1 of 12/.test(document.querySelector('.parquet-viewer__find-state')?.innerText ?? '')`,
          8000,
        ),
        "Only matching rows did not filter to the 12 query hits",
      );
      expect(
        await page.evaluate(`!document.querySelector('.parquet-viewer__filterbar')`),
        "query-based filtering unexpectedly opened the advanced rules builder",
      );
      const firstPage = json(
        await page.evaluate(`JSON.stringify((() => {
          const rows = [...document.querySelectorAll('.parquet-table .ant-table-row')];
          return {
            rows: rows.length,
            indexes: rows.map((row) => row.children[0]?.innerText ?? null),
            names: rows.map((row) => row.children[2]?.innerText ?? null),
          };
        })())`),
      );
      expect(firstPage.rows > 0, "query filtering rendered no rows on the first matching page");
      expect(firstPage.indexes[0] === "1", `first matching row is ${firstPage.indexes[0]}`);
      expect(firstPage.names[0] === "service-a-0", `first matching name is ${firstPage.names[0]}`);
      expect(
        firstPage.names.every((name) => /^service-a-\d+$/.test(name ?? "")),
        `first matching page contains non-matching rows: ${JSON.stringify(firstPage.names)}`,
      );

      await clickNextPage(page);
      expect(
        await page.waitFor(
          `document.querySelector('.parquet-viewer__pager-page')?.innerText === 'Page 2 of ${expectedPages}'`,
          4000,
        ),
        "next matching page did not advance to page 2",
      );
      const secondPage = json(
        await page.evaluate(`JSON.stringify((() => {
          const rows = [...document.querySelectorAll('.parquet-table .ant-table-row')];
          return {
            rows: rows.length,
            indexes: rows.map((row) => Number(row.children[0]?.innerText ?? 0)),
            names: rows.map((row) => row.children[2]?.innerText ?? null),
          };
        })())`),
      );
      expect(secondPage.rows > 0, "second matching page has no rows");
      expect(
        secondPage.indexes.every((index) => index > size),
        `second matching page did not jump past the first original page: ${JSON.stringify(secondPage.indexes)}`,
      );
      expect(
        secondPage.names.every((name) => /^service-a-\d+$/.test(name ?? "")),
        `second matching page contains non-matching rows: ${JSON.stringify(secondPage.names)}`,
      );

      await page.evaluate(`(() => {
        const input = document.querySelector('.parquet-viewer__find-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'service-zzz');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      expect(
        await page.waitFor(
          `/0 matches/.test(document.querySelector('.parquet-viewer__find-state')?.innerText ?? '') &&
            /No rows in the file match the filters\\./.test(document.querySelector('.parquet-viewer__no-rows--filtered')?.innerText ?? '')`,
          8000,
        ),
        "query filtering did not show the zero-match empty state",
      );
      expect(
        (await page.evaluate(
          `document.querySelectorAll('.parquet-table .ant-table-row').length`,
        )) === 0,
        "zero-match query filtering still rendered rows",
      );

      await page.evaluate(`document.querySelector('.parquet-viewer__find-clear')?.click()`);
      expect(
        await page.waitFor(
          `document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'false' &&
            document.querySelectorAll('.parquet-table .ant-table-row').length > 0`,
          4000,
        ),
        "clearing the query did not turn Only matching rows off and restore the rows",
      );

      await page.evaluate(`(() => {
        const input = document.querySelector('.parquet-viewer__find-input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'service-a-');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await page.waitFor(
        `document.querySelector('[data-only-matching-rows]')?.disabled === false`,
        2000,
      );
      await page.evaluate(`document.querySelector('[data-only-matching-rows]')?.click()`);
      await page.waitFor(
        `document.querySelector('.parquet-viewer__pager-page')?.innerText === 'Page 1 of ${expectedPages}'`,
        8000,
      );
      await page.evaluate(`document.querySelector('[data-only-matching-rows]')?.click()`);
      expect(
        await page.waitFor(
          `document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'false' &&
            document.querySelectorAll('.parquet-table .ant-table-row').length > ${firstPage.rows}`,
          4000,
        ),
        "turning Only matching rows off did not restore the complete page",
      );
      return `query-only filtering matched ${expectedMatches} rows across ${expectedPages} matching pages, with zero-match, clear and toggle-off paths`;
    },
  },
  {
    name: "parquet-find-transient",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const setQuery = (text) =>
        page.evaluate(`(() => {
          const input = document.querySelector('.parquet-viewer__find-input');
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
          setter.call(input, ${JSON.stringify(text)});
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })()`);

      await setQuery("service-a-");
      await page.waitFor(
        `document.querySelector('[data-only-matching-rows]')?.disabled === false`,
        2000,
      );
      await page.evaluate(`document.querySelector('[data-only-matching-rows]')?.click()`);
      expect(
        await page.waitFor(
          `document.querySelector('.parquet-viewer__pager-page')?.innerText === 'Page 1 of 12' &&
            /1 of 12/.test(document.querySelector('.parquet-viewer__find-state')?.innerText ?? '')`,
          8000,
        ),
        "query filtering did not start before the Clear cache check",
      );

      await page.evaluate(`window.postMessage({ type: 'clearParquetCache', content: {} }, '*')`);
      expect(
        await page.waitFor(
          `document.querySelector('.parquet-viewer__find-input')?.value === '' &&
            document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'false' &&
            document.querySelectorAll('.parquet-table .ant-table-row').length > 1`,
          20_000,
        ),
        "Clear cache left the transient query or Only matching rows behind",
      );

      await setQuery("service-a-");
      await page.waitFor(
        `document.querySelector('[data-only-matching-rows]')?.disabled === false`,
        2000,
      );
      await page.evaluate(`document.querySelector('[data-only-matching-rows]')?.click()`);
      await page.waitFor(
        `document.querySelector('.parquet-viewer__pager-page')?.innerText === 'Page 1 of 12'`,
        8000,
      );
      await page.navigate(`${base}/harness-parquet?mixed=1&reopen=1`);
      expect(
        await page.waitFor(
          `!!document.querySelector('.parquet-viewer__cell') &&
            document.querySelectorAll('.parquet-table .ant-table-row').length > 1`,
          15_000,
        ),
        "the same document did not remount for the transient-state check",
      );
      expect(
        await page.waitFor(
          `document.querySelector('.parquet-viewer__find-input')?.value === '' &&
            document.querySelector('[data-only-matching-rows]')?.getAttribute('aria-pressed') === 'false' &&
            !document.querySelector('.parquet-viewer__filterbar')`,
          3000,
        ),
        "the Find query, toggle or rules builder survived reopening the document",
      );
      return "Clear cache and reopening both reset Find query, Only matching rows and the rules builder";
    },
  },
];
