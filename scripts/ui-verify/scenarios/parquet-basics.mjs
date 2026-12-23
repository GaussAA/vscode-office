import {
  ROWS,
  clickNextPage,
  expect,
  firstRowCell,
  json,
  jumpJsonl,
  openEmptyJsonl,
  openJsonl,
  openParquet,
  pageSize,
  pagerState,
  rangeOf,
  unexpected,
} from "../helpers.mjs";

/** 20 scenario(s); the runner concatenates these lists. */
export default [
  {
    name: "parquet-empty",
    async run({ page, base }) {
      await openParquet(page, base, "?empty=1");
      const state = json(
        await page.evaluate(`JSON.stringify({
                range: document.querySelector('.parquet-viewer__pager-info')?.innerText ?? null,
                empty: document.querySelector('.parquet-viewer__no-rows')?.innerText ?? null,
                columns: document.querySelectorAll('.parquet-viewer__list-item').length,
                jumpDisabled: document.querySelector('.parquet-viewer__row-jump input')?.disabled ?? null,
                goDisabled: document.querySelector('[data-row-jump-go]')?.disabled ?? null,
                cells: document.querySelectorAll('.parquet-viewer__cell').length,
            })`),
      );
      // Said once, in the body. The footer used to repeat it, which made the bottom bar look
      // like a second error.
      expect(state.range === "", `empty pager says ${state.range}`);
      expect(state.empty === "No rows", `table empty text is ${state.empty}`);
      expect(state.columns === 1, `sidebar rendered ${state.columns} columns`);
      expect(state.cells === 0, `empty file rendered ${state.cells} cells`);
      expect(state.jumpDisabled === true, "jump accepted a row in an empty file");
      expect(state.goDisabled === true, "Go stayed enabled in an empty file");
      return "0 rows: explicit empty state, sized chrome";
    },
  },
  {
    name: "parquet-edge-types",
    async run({ page, base }) {
      await openParquet(page, base, "?types=1");
      const state = json(
        await page.evaluate(`JSON.stringify((() => {
                const headers = [...document.querySelectorAll('.parquet-table thead th')];
                const longHeader = headers.find(h => h.innerText.toLowerCase().includes('very long column'));
                const cells = [...((${ROWS}[0])?.children ?? [])];
                return {
                    headers: headers.map(h => h.innerText),
                    longHeaderHeight: longHeader ? Math.round(longHeader.getBoundingClientRect().height) : 0,
                    longHeaderTitle: longHeader?.getAttribute('title') ?? null,
                    missing: cells[2]?.innerText ?? null,
                    when: cells[3]?.innerText ?? null,
                    blob: cells[5]?.innerText ?? null,
                };
            })())`),
      );
      expect(state.headers.length === 6, `rendered ${state.headers.length} headers`);
      expect(/very long column name/i.test(state.headers.join(" ")), "long unicode header missing");
      expect(state.longHeaderHeight <= 40, `long header wrapped to ${state.longHeaderHeight}px`);
      expect(state.longHeaderTitle, "long header has no title for the full name");
      expect(/^null$/i.test(state.missing ?? ""), `null cell rendered as ${JSON.stringify(state)}`);
      expect(/^\d{4}-\d{2}-\d{2}T/.test(state.when ?? ""), `timestamp rendered as ${state.when}`);
      expect(state.blob === "0x00 01 02 ff", `binary rendered as ${state.blob}`);
      return "null / timestamp / binary / long unicode header";
    },
  },
  {
    name: "parquet-error",
    async run({ page, base }) {
      await openParquet(page, base, "?bad=1");
      const state = json(
        await page.evaluate(`JSON.stringify({
                file: document.querySelector('.parquet-viewer__error-file-name')?.innerText ?? null,
                title: document.querySelector('.parquet-viewer__error-title')?.innerText ?? null,
                text: document.querySelector('.parquet-viewer__error-text')?.innerText ?? null,
                detail: document.querySelector('.parquet-viewer__error-raw pre')?.textContent ?? null,
                buttons: [...document.querySelectorAll('.parquet-viewer__error-actions button')]
                    .map(b => b.textContent.trim()),
                role: document.querySelector('.parquet-viewer__error')?.getAttribute('role') ?? null,
                table: !!document.querySelector('.parquet-table'),
            })`),
      );
      // This state loses the whole chrome, so the file has to be named here or nowhere.
      expect(state.file === "parquet-sample", `error state does not name the file: ${state.file}`);
      // The headline is a sentence; the parser's own words live under the details.
      expect(
        !!state.title && !/footer|PAR1|invalid/i.test(state.title),
        `error title is still the parser's message: ${state.title}`,
      );
      expect(
        /truncated|not a parquet/i.test(state.text ?? ""),
        `error body does not explain the file: ${state.text}`,
      );
      expect(
        /footer|PAR1|parquet/i.test(state.detail ?? ""),
        `raw message is gone: ${state.detail}`,
      );
      // The whole chrome is gone in this state; without a live region a screen-reader user
      // gets no announcement at all, only an empty page.
      expect(state.role === "alert", `error state is not announced (role=${state.role})`);
      expect(
        state.buttons.includes("Retry") && state.buttons.includes("Reveal in Explorer"),
        `error state has no way out: ${JSON.stringify(state.buttons)}`,
      );
      // The message is what a bug report needs; copying it used to be impossible.
      const copyError = await page.evaluate(`(() => {
                const button = document.querySelector('[aria-label="Copy error details"]');
                if (!button) return null;
                button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return true;
            })()`);
      expect(copyError, "the error pane cannot copy its own message");
      const errorReceipt = await page.waitFor(
        `!!document.querySelector('[aria-label="Copied"]')`,
        4000,
      );
      expect(errorReceipt, "copying the error message gave no receipt");
      expect(!state.table, "a broken file still rendered a table");
      return "broken file: named, explained, escapable";
    },
  },
  {
    name: "parquet-zstd",
    docs: "parquet-zstd.png",
    async run({ page, base }) {
      // No query: the harness serves `sample.parquet`, the committed ZSTD fixture. Rendering
      // it at all proves hyparquet-compressors decoded the columns.
      await openParquet(page, base, "");
      const size = await pageSize(page);
      const state = await pagerState(page);
      expect(state.range === rangeOf(size, 0, 300), `zstd range: ${state.range}`);
      expect(state.first === "1", `zstd first row: ${state.first}`);
      const names = json(
        await page.evaluate(
          `JSON.stringify([...document.querySelectorAll('.parquet-viewer__list-name')].map(n => n.textContent))`,
        ),
      );
      expect(names.join(",") === "f32,f64", `zstd columns: ${names.join(",")}`);
      // The reason this fork exists is that it decodes what upstream cannot. Say so.
      const codec = await page.evaluate(
        `[...document.querySelectorAll('.parquet-viewer__meta-item')]
                .map(item => item.innerText.replace(/\\s+/g, ' ').trim())
                .find(text => /ZSTD/i.test(text)) ?? null`,
      );
      expect(codec, "the ZSTD codec is not shown anywhere in the top bar");
      const align = json(
        await page.evaluate(`JSON.stringify({
                header: getComputedStyle(document.querySelectorAll('.ant-table-thead th')[1]).textAlign,
                cell: getComputedStyle(${firstRowCell(1)}).textAlign,
                value: getComputedStyle(${firstRowCell(1)}.querySelector('.parquet-viewer__cell')).textAlign,
            })`),
      );
      expect(
        align.header === "right" && align.cell === "right" && align.value === "right",
        `numeric alignment: ${JSON.stringify(align)}`,
      );
      return `ZSTD sample: ${state.range}, ${names.join("/")}`;
    },
  },
  {
    name: "parquet-paging",
    docs: "parquet-types.png",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const size = await pageSize(page);
      const first = await pagerState(page);
      expect(first.range === rangeOf(size, 0, 300), `page 1 range: ${first.range}`);
      expect(first.first === "1", `page 1 first row: ${first.first}`);
      await clickNextPage(page);
      const second = await pagerState(page);
      expect(second.range === rangeOf(size, 1, 300), `page 2 range: ${second.range}`);
      expect(second.first === String(size + 1), `page 2 first row: ${second.first}`);
      const pagerTitles = json(
        await page.evaluate(`JSON.stringify({
                previous: document.querySelector('button[aria-label="Previous page"]')?.getAttribute('title') ?? null,
                next: document.querySelector('button[aria-label="Next page"]')?.getAttribute('title') ?? null,
            })`),
      );
      expect(
        pagerTitles.previous === "Previous page" && pagerTitles.next === "Next page",
        `pager titles: ${JSON.stringify(pagerTitles)}`,
      );
      return `${rangeOf(size, 0, 300)} then ${rangeOf(size, 1, 300)}`;
    },
  },
  {
    name: "parquet-sidebar",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      const size = await pageSize(page);
      const state = json(
        await page.evaluate(`JSON.stringify({
                meta: [...document.querySelectorAll('.parquet-viewer__meta-item')].map((element) => element.innerText.trim()),
                siderBorder: getComputedStyle(document.querySelector('.parquet-viewer__sider')).borderRightWidth,
                topbarBorder: getComputedStyle(document.querySelector('.parquet-viewer__topbar')).borderBottomWidth,
                footerBorder: getComputedStyle(document.querySelector('.parquet-viewer__bottombar')).borderTopWidth,
            })`),
      );
      // Rows, columns, file size, codec, author. The size is one of the four questions
      // PRODUCT.md says the file is opened to answer, and it used to be the only one missing.
      expect(
        state.meta.length === 5 &&
          state.meta.some((item) => /CODEC/i.test(item)) &&
          state.meta.some((item) => /\d+\s?(B|KB|MB|GB)$/i.test(item.trim())),
        `topbar meta items: ${JSON.stringify(state.meta)}`,
      );
      expect(
        state.siderBorder === "0px" && state.topbarBorder === "0px" && state.footerBorder === "0px",
        `region borders: ${JSON.stringify(state)}`,
      );

      const before = await page.evaluate(
        `document.querySelector('.parquet-viewer__sider').getBoundingClientRect().width`,
      );
      await page.evaluate(`(() => {
                const handle = document.querySelector('.parquet-viewer__resizer');
                handle.focus();
                handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            })()`);
      const after = await page.evaluate(
        `document.querySelector('.parquet-viewer__sider').getBoundingClientRect().width`,
      );
      expect(after === before + 16, `resizer width: ${before} -> ${after}`);

      // 60 fields used to be 60 tab stops between the search box and the grid.
      const stops = await page.evaluate(
        `[...document.querySelectorAll('.parquet-viewer__list-item')].filter(b => b.tabIndex === 0).length`,
      );
      expect(stops === 1, `the schema list exposes ${stops} tab stops`);

      // The filter narrows the list, never the table.
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__field-filter');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'na');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      const filtered = json(
        await page.evaluate(`JSON.stringify({
                names: [...document.querySelectorAll('.parquet-viewer__list-name')].map(n => n.textContent),
                columns: document.querySelector('.parquet-viewer__table-wrap')?.getAttribute('aria-colcount'),
                count: document.querySelector('.parquet-viewer__sider-count')?.innerText,
            })`),
      );
      expect(
        filtered.names.join(",") === "name" && filtered.columns === "5",
        `filter changed the wrong thing: ${JSON.stringify(filtered)}`,
      );
      expect(
        filtered.count === "1/4",
        `the heading count does not show the filter: ${filtered.count}`,
      );

      // Arrow keys walk the filtered list and bring the field into view.
      await page.evaluate(`(() => {
                const item = document.querySelector('.parquet-viewer__list-item');
                item.focus();
                item.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            })()`);
      const walked = await page.evaluate(
        `document.querySelector('.parquet-viewer__list-item--active')?.getAttribute('aria-current')`,
      );
      expect(walked === "true", `arrow keys did not activate the field: ${walked}`);

      // A clipped badge made TIMESTAMP_MILLIS and TIMESTAMP_MICROS identical.
      const clipped = json(
        await page.evaluate(`JSON.stringify([...document.querySelectorAll('.parquet-viewer__list-type')]
                .filter(badge => badge.scrollWidth > badge.clientWidth + 1)
                .map(badge => badge.textContent))`),
      );
      expect(clipped.length === 0, `type badges are clipped: ${JSON.stringify(clipped)}`);

      // The filter needs a way back that is not "select the text and delete it" — and clearing
      // it also restores the state this scenario documents.
      const cleared = await page.evaluate(`(() => {
                const clearBtn = document.querySelector('.parquet-viewer__field-filter-clear');
                if (!clearBtn) return null;
                clearBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return true;
            })()`);
      expect(cleared, "the field filter has no clear button");
      const unfiltered = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-item').length === 4`,
        4000,
      );
      expect(unfiltered, "clearing the filter did not restore the fields");

      // Where you are in the file, not only how many rows that is.
      const pageLabel = await page.evaluate(
        `(document.querySelector('.parquet-viewer__pager-page')?.innerText ?? '').trim()`,
      );
      const totalPages = Math.ceil(300 / size);
      expect(
        pageLabel === `Page 1 of ${totalPages}`,
        `pager page position: "${pageLabel}" (expected Page 1 of ${totalPages})`,
      );

      // Density: spare viewport width grows the columns, but only up to a cap. Stretching a
      // four-column file to fill 1239px turned `id` into a 273px panel.
      const layout = json(
        await page.evaluate(`JSON.stringify((() => {
                const wrap = document.querySelector('.parquet-viewer__table-wrap');
                const heads = [...document.querySelectorAll('.parquet-table thead th')];
                const body = [...document.querySelectorAll('.ant-table-tbody-virtual-holder-inner > *')][0];
                const cells = [...(body?.querySelectorAll('.ant-table-cell') ?? [])];
                return {
                    wrap: Math.round(wrap?.getBoundingClientRect().width ?? 0),
                    headWidths: heads.map(th => Math.round(th.getBoundingClientRect().width)),
                    cellWidths: cells.map(cell => Math.round(cell.getBoundingClientRect().width)),
                };
            })())`),
      );
      const dataHeads = layout.headWidths.slice(1);
      const widest = Math.max(...dataHeads);
      expect(
        widest <= 240,
        `a column grew to ${widest}px (cap is 240): ${JSON.stringify(layout.headWidths)}`,
      );
      expect(
        widest > 120,
        `columns did not use the spare width at all: ${JSON.stringify(layout.headWidths)}`,
      );
      // The body has to lay out at the same widths, or the header lies about its own columns.
      expect(
        layout.cellWidths.join(",") === layout.headWidths.join(","),
        `body ${JSON.stringify(layout.cellWidths)} vs header ${JSON.stringify(layout.headWidths)}`,
      );

      return `${state.meta.length} inline meta items, filterable schema, one tab stop`;
    },
  },
  {
    name: "parquet-column-resize",
    async run({ page, base }) {
      // Twelve columns: the table overflows, so the widths this scenario sets are the widths
      // that render. On a four-column file antd stretches the columns to fill the viewport and
      // a 80px drag lands as a much larger step.
      await openParquet(page, base, "?preview=1");
      const measure = `(() => {
                const heads = [...document.querySelectorAll('.parquet-table thead th')];
                const nameHead = heads[2];
                const colIndex = nameHead?.getAttribute('aria-colindex');
                const cell = document.querySelector(
                    '.ant-table-tbody-virtual .ant-table-cell[aria-colindex="' + colIndex + '"]',
                );
                return {
                    heads: heads.length,
                    resizers: document.querySelectorAll('.parquet-viewer__column-resizer').length,
                    nameWidth: nameHead ? Math.round(nameHead.getBoundingClientRect().width) : null,
                    cellWidth: cell ? Math.round(cell.getBoundingClientRect().width) : null,
                    separatorRole: document.querySelector('.parquet-viewer__column-resizer')?.getAttribute('role'),
                };
            })()`;
      const before = json(await page.evaluate(`JSON.stringify(${measure})`));
      // The index column keeps its width: only data columns own a handle.
      expect(
        before.resizers === before.heads - 1,
        `${before.resizers} handles for ${before.heads} columns`,
      );
      expect(before.separatorRole === "separator", `resizer role: ${before.separatorRole}`);

      // Drag the NAME column 80px wider. The handle sits on the header's right edge; the width
      // the virtual scroller uses has to follow, not just the header's.
      const dragged = await page.evaluate(`(() => {
                const heads = [...document.querySelectorAll('.parquet-table thead th')];
                const head = heads[2];
                const handle = head?.querySelector('.parquet-viewer__column-resizer');
                if (!handle) return null;
                const box = handle.getBoundingClientRect();
                const x = box.left + box.width / 2;
                const y = box.top + box.height / 2;
                const at = (px) => ({ clientX: px, clientY: y, bubbles: true, pointerId: 1, button: 0, buttons: 1 });
                handle.dispatchEvent(new PointerEvent('pointerdown', at(x)));
                handle.dispatchEvent(new PointerEvent('pointermove', at(x + 80)));
                handle.dispatchEvent(new PointerEvent('pointerup', at(x + 80)));
                return true;
            })()`);
      expect(dragged, "the NAME column has no resize handle");
      await new Promise((resolve) => setTimeout(resolve, 200));
      const after = json(await page.evaluate(`JSON.stringify(${measure})`));
      expect(
        after.nameWidth === before.nameWidth + 80,
        `header width ${before.nameWidth} -> ${after.nameWidth}`,
      );
      expect(
        after.cellWidth >= after.nameWidth - 1,
        `body cell width ${after.cellWidth} did not follow the header (${after.nameWidth})`,
      );

      // It survives a reload: a column width is a reading decision, not a per-visit one. The
      // per-file UI entry is cleared by `openParquet` unless this path asks to keep it.
      await openParquet(page, base, "?preview=1", { keepUiState: true });
      const reloaded = json(await page.evaluate(`JSON.stringify(${measure})`));
      expect(
        reloaded.nameWidth === after.nameWidth,
        `width did not persist: ${reloaded.nameWidth} after reload, ${after.nameWidth} before`,
      );

      // Double-click resets it.
      await page.evaluate(`(() => {
                const heads = [...document.querySelectorAll('.parquet-table thead th')];
                const head = heads[2];
                head?.querySelector('.parquet-viewer__column-resizer')
                    ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            })()`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const reset = json(await page.evaluate(`JSON.stringify(${measure})`));
      expect(
        reset.nameWidth === before.nameWidth,
        `double-click did not reset the width: ${reset.nameWidth} vs ${before.nameWidth}`,
      );

      // Keyboard parity: the handle is a separator, so arrows resize it.
      await page.evaluate(`(() => {
                const heads = [...document.querySelectorAll('.parquet-table thead th')];
                const head = heads[2];
                const handle = head?.querySelector('.parquet-viewer__column-resizer');
                handle?.focus();
                handle?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            })()`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const keyed = json(await page.evaluate(`JSON.stringify(${measure})`));
      expect(
        keyed.nameWidth === before.nameWidth + 8,
        `arrow key resize: ${before.nameWidth} -> ${keyed.nameWidth}`,
      );
      return "column widths: drag, persist, reset, keyboard";
    },
  },
  {
    name: "parquet-ui-state-per-file",
    async run({ page, base }) {
      // A filter and a page position are per document now. If either key were global (or the old
      // webview-path key), the preview opened at the end would inherit the mixed filter/page.
      await openParquet(page, base, "?mixed=1");
      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__field-filter');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'name');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      const filtered = await page.waitFor(
        `document.querySelector('.parquet-viewer__field-filter')?.value === 'name'`,
      );
      expect(filtered, "the field filter did not accept the typed value");
      const countAfter = json(
        await page.evaluate(`JSON.stringify({
                    count: document.querySelector('.parquet-viewer__sider-count')?.textContent ?? null,
                    visible: document.querySelectorAll('.parquet-viewer__list-item').length,
                })`),
      );
      expect(countAfter.count === "1/4", `filtered count is ${countAfter.count}`);
      expect(countAfter.visible === 1, `filtered rows: ${countAfter.visible}`);

      await clickNextPage(page);
      const saved = await pagerState(page);
      // The row save runs after the page rows land; give the effect a beat before reloading.
      await new Promise((resolve) => setTimeout(resolve, 200));

      await openParquet(page, base, "?mixed=1", { keepUiState: true });
      const restored = await page.waitFor(
        `document.querySelector('.parquet-viewer__field-filter')?.value === 'name'
                    && document.querySelector('.parquet-viewer__pager-info')?.innerText === ${JSON.stringify(saved.range)}`,
        8000,
      );
      const after = json(
        await page.evaluate(`JSON.stringify({
                    filter: document.querySelector('.parquet-viewer__field-filter')?.value ?? null,
                    range: document.querySelector('.parquet-viewer__pager-info')?.innerText ?? null,
                    count: document.querySelector('.parquet-viewer__sider-count')?.textContent ?? null,
                })`),
      );
      expect(restored, `filter/row did not restore: ${JSON.stringify(after)}`);
      expect(after.count === "1/4", `restored count is ${after.count}`);

      // A different document must not inherit the mixed state. Navigate without `openParquet`
      // so the stored state is not cleared: the isolation is the assertion.
      await page.navigate(`${base}/harness-parquet?preview=1`);
      const previewReady = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__cell') && !!document.querySelector('.parquet-table .ant-table-row')`,
      );
      expect(previewReady, "the preview file did not render");
      const isolated = json(
        await page.evaluate(`JSON.stringify({
                    filter: document.querySelector('.parquet-viewer__field-filter')?.value ?? null,
                    range: document.querySelector('.parquet-viewer__pager-info')?.innerText ?? null,
                })`),
      );
      const previewSize = await pageSize(page);
      expect(isolated.filter === "", `preview inherited the mixed filter: ${isolated.filter}`);
      expect(
        isolated.range === rangeOf(previewSize, 0, 6),
        `preview inherited a page position: ${isolated.range}`,
      );
      return `filter 1/4 and ${saved.range} restored; preview stayed clean`;
    },
  },
  {
    name: "parquet-table-fills-viewport",
    async run({ page, base }) {
      // A page is one screenful, so the grid is supposed to reach the bottom bar. It did not:
      // antd 6 renders the loading wrapper as `.ant-spin`, the stylesheet still named antd 4/5's
      // `.ant-spin-nested-loading`, and the broken height chain let the table stop at its content
      // height — 23px short on a full page, 703px short on a six-row page. Both cases are asserted
      // here because the short one is the one a human notices.
      const gapOf = async () =>
        json(
          await page.evaluate(`JSON.stringify((() => {
                    const wrap = document.querySelector('.parquet-viewer__table-wrap');
                    const table = document.querySelector('.ant-table');
                    if (!wrap || !table) return { gap: null, rows: 0 };
                    return {
                        gap: Math.round(wrap.getBoundingClientRect().bottom - table.getBoundingClientRect().bottom),
                        rows: document.querySelectorAll('.ant-table-row').length,
                        wrap: Math.round(wrap.getBoundingClientRect().height),
                    };
                })())`),
        );

      await openParquet(page, base, "?mixed=1");
      const full = await gapOf();
      expect(full.rows > 0, "the mixed fixture rendered no rows");
      expect(
        full.gap === 0,
        `a full page leaves ${full.gap}px between the grid and the bottom bar`,
      );

      // A short page: six rows in a viewport that fits ~26. This is the same defect at 30x the size.
      await openParquet(page, base, "?preview=1");
      const short = await gapOf();
      expect(short.rows > 0, "the preview fixture rendered no rows");
      expect(
        short.gap === 0,
        `a short page leaves ${short.gap}px of bare background below the grid`,
      );

      return `grid reaches the bottom bar (${full.rows} rows, then ${short.rows})`;
    },
  },
  {
    name: "parquet-tokens",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1");
      // Ten icon tokens used to repeat four `var(--vscode-charts-*)` reads. They are aliases of
      // six base tokens now; a design token is only a source of truth if the aliases really
      // resolve to it, so assert the graph instead of trusting the stylesheet.
      const tokens = json(
        await page.evaluate(`JSON.stringify((() => {
                const root = document.querySelector('.parquet-viewer');
                const style = getComputedStyle(root);
                const value = (name) => style.getPropertyValue(name).trim();
                return {
                    blue: value('--pv-chart-blue'),
                    rows: value('--pv-icon-rows'),
                    numeric: value('--pv-icon-numeric'),
                    purple: value('--pv-chart-purple'),
                    author: value('--pv-icon-author'),
                    datetime: value('--pv-icon-datetime'),
                    teal: value('--pv-chart-teal'),
                    schema: value('--pv-icon-schema'),
                    structure: value('--pv-icon-structure'),
                };
            })())`),
      );
      expect(tokens.blue === "#3794ff", `chart blue resolved to "${tokens.blue}"`);
      expect(
        tokens.rows === tokens.blue && tokens.numeric === tokens.blue,
        `the blue icons do not share one token: ${JSON.stringify(tokens)}`,
      );
      expect(
        tokens.author === tokens.purple && tokens.datetime === tokens.purple,
        `the purple icons do not share one token: ${JSON.stringify(tokens)}`,
      );
      expect(
        tokens.schema === tokens.teal && tokens.structure === tokens.teal,
        `the teal icons do not share one token: ${JSON.stringify(tokens)}`,
      );
      return `icon tokens alias 6 chart colours (blue ${tokens.blue})`;
    },
  },
  {
    name: "parquet-profile-badges",
    async run({ page, base }) {
      await openParquet(page, base, "?stats=1&profile=1");
      const ready = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-null').length === 4`,
      );
      expect(ready, "the profile badges never rendered");
      const state = json(
        await page.evaluate(`JSON.stringify((() => {
                const rows = [...document.querySelectorAll('.parquet-viewer__list-item')];
                return {
                    badges: rows.map(row => row.querySelector('.parquet-viewer__list-null')?.textContent ?? null),
                    labels: rows.map(row => row.getAttribute('aria-label')),
                };
            })())`),
      );
      // stats.parquet is built with real footer statistics: id 0%, name 20% (60 nulls in
      // 300 rows), active has no statistics at all, score covers 1 of its 2 row groups.
      expect(state.badges[0] === "null 0%", `id badge is ${state.badges[0]}`);
      expect(state.badges[1] === "null 20%", `name badge is ${state.badges[1]}`);
      expect(state.badges[2] === "—", `missing statistics badge is ${state.badges[2]}`);
      expect(state.badges[3] === "—", `partial statistics badge is ${state.badges[3]}`);
      // The badge is aria-hidden; the sentence has to reach the row's accessible name.
      expect(
        state.labels[1].includes("20% of rows are null"),
        `the field row never says what 20% means: ${state.labels[1]}`,
      );
      expect(
        state.labels[2].includes("No row-group statistics"),
        `a missing-statistics row appears to have statistics: ${state.labels[2]}`,
      );
      expect(
        state.labels[3].includes("Partial statistics"),
        `a partial answer reads as a complete one: ${state.labels[3]}`,
      );
      return "null share + missing + partial, each spoken in aria-label";
    },
  },
  {
    name: "parquet-profile-mixed-honest",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1&profile=1");
      const ready = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-null').length === 4`,
      );
      expect(ready, "the mixed profile badges never rendered");
      const state = json(
        await page.evaluate(`JSON.stringify({
          badges: [...document.querySelectorAll('.parquet-viewer__list-null')].map(n => n.textContent),
          labels: [...document.querySelectorAll('.parquet-viewer__list-item')].map(row => row.getAttribute('aria-label')),
        })`),
      );
      // every column of mixed.parquet has statistics over its single row group and no nulls.
      expect(
        state.badges.length === 4 && state.badges.every((badge) => badge === "null 0%"),
        `mixed badges are not the file's 0%: ${JSON.stringify(state.badges)}`,
      );
      expect(
        state.labels.every((label) => label.includes("0% of rows are null")),
        `mixed aria labels do not say 0%: ${JSON.stringify(state.labels)}`,
      );
      return "mixed's real profile is 4 × null 0%, not a canned 12%/missing/partial";
    },
  },
  {
    name: "parquet-profile-list-empty",
    async run({ page, base }) {
      await openParquet(page, base, "?nested=1&profile=1");
      const ready = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-null').length === 3`,
      );
      expect(ready, "the nested profile badges never rendered");
      const before = json(
        await page.evaluate(`JSON.stringify([...document.querySelectorAll('.parquet-viewer__list-item')].map(row => ({
            name: row.dataset.column,
            badge: row.querySelector('.parquet-viewer__list-null')?.textContent ?? null,
            label: row.getAttribute('aria-label'),
        })))`),
      );
      const tags = before.find((row) => row.name === "tags");
      const meta = before.find((row) => row.name === "meta");
      // LIST and STRUCT values have no row-level statistics: the rail must say "ask", not
      // stay silent, and the aria sentence must explain the question mark.
      expect(tags?.badge === "null ?", `LIST badge is ${tags?.badge}`);
      expect(meta?.badge === "null ?", `STRUCT badge is ${meta?.badge}`);
      expect(
        tags?.label.includes("statistics") && tags?.label.includes("scan"),
        `the LIST badge is unexplained: ${tags?.label}`,
      );

      // Opening the profile scans the column; one click is the whole price of the answer.
      await page.evaluate(`(() => {
          const row = [...document.querySelectorAll('.parquet-viewer__list-item')]
              .find(item => item.dataset.column === 'tags');
          row?.querySelector('.parquet-viewer__list-null')?.click();
      })()`);
      await page.waitFor(`!!document.querySelector('.parquet-viewer__profile')`);
      const scanned = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__profile-empty')`,
      );
      expect(scanned, "the LIST scan never reported an empty share");
      const panel = json(
        await page.evaluate(`JSON.stringify({
            empty: document.querySelector('.parquet-viewer__profile-empty')?.textContent ?? null,
            values: [...document.querySelectorAll('.parquet-viewer__profile-value')].map(n => n.textContent),
            counts: [...document.querySelectorAll('.parquet-viewer__profile-count')].map(n => n.textContent),
            note: document.querySelector('.parquet-viewer__profile-note')?.textContent ?? null,
        })`),
      );
      // 2 null lists + 2 empty lists of 6 rows.
      expect(panel.empty === "empty 67%", `empty share is ${panel.empty}`);
      expect(panel.values.length === 2, `top-N has ${panel.values.length} rows`);
      expect(
        panel.values.includes('["ko","en"]') && panel.values.includes('["ja"]'),
        `top-N lost the populated lists: ${JSON.stringify(panel.values)}`,
      );
      // Each populated list occurs once; nulls and empty lists are counted in the share, not
      // in the histogram.
      expect(
        panel.counts.length === 2 && panel.counts.every((count) => count === "1"),
        `top-N counts are ${JSON.stringify(panel.counts)}`,
      );
      expect(panel.note.includes("6 of 6"), `the note does not admit coverage: ${panel.note}`);
      expect(panel.note.includes("2 distinct"), `the note does not state distinct: ${panel.note}`);

      await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
      await page.waitFor(`!document.querySelector('.parquet-viewer__profile')`);
      const after = json(
        await page.evaluate(`JSON.stringify((() => {
            const row = [...document.querySelectorAll('.parquet-viewer__list-item')]
                .find(item => item.dataset.column === 'tags');
            return {
                badge: row?.querySelector('.parquet-viewer__list-null')?.textContent ?? null,
                label: row?.getAttribute('aria-label') ?? null,
            };
        })())`),
      );
      expect(after.badge === "empty 67%", `the rail still shows ${after.badge}`);
      expect(
        after.label.includes("67% of the scanned rows are null or empty"),
        `the scanned share is unexplained: ${after.label}`,
      );
      return "LIST null ? → empty 67% after one scan, top-N excludes null/empty rows";
    },
  },
  {
    name: "parquet-profile-scan-structured",
    async run({ page, base }) {
      await openParquet(page, base, "?nested=1&profile=1");
      const ready = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-null').length === 3`,
      );
      expect(ready, "the nested profile badges never rendered");
      const button = await page.waitFor(`!!document.querySelector('.parquet-viewer__sider-scan')`);
      expect(button, "the structured-scan action never appeared in the rail");
      const before = json(
        await page.evaluate(`JSON.stringify({
                button: document.querySelector('.parquet-viewer__sider-scan')?.textContent?.trim() ?? null,
                tags: [...document.querySelectorAll('.parquet-viewer__list-item')]
                    .find(row => row.dataset.column === 'tags')?.querySelector('.parquet-viewer__list-null')?.textContent ?? null,
                meta: [...document.querySelectorAll('.parquet-viewer__list-item')]
                    .find(row => row.dataset.column === 'meta')?.querySelector('.parquet-viewer__list-null')?.textContent ?? null,
            })`),
      );
      expect(before.tags === "null ?" && before.meta === "null ?", JSON.stringify(before));
      expect(before.button.includes("Scan LIST/STRUCT"), `the action is labelled ${before.button}`);

      // One click resolves every structured column in a single host scan.
      await page.evaluate(`document.querySelector('.parquet-viewer__sider-scan')?.click()`);
      const filled = await page.waitFor(
        `(() => {
            const badge = (name) => [...document.querySelectorAll('.parquet-viewer__list-item')]
                .find(row => row.dataset.column === name)
                ?.querySelector('.parquet-viewer__list-null')?.textContent ?? null;
            return badge('tags') === 'empty 67%' && badge('meta') === 'empty 33%';
        })()`,
        4000,
      );
      expect(filled, "the batch scan did not fill both structured badges");
      const hidden = await page.waitFor(`!document.querySelector('.parquet-viewer__sider-scan')`);
      expect(hidden, "the batch action stayed after every structured column was answered");
      const after = json(
        await page.evaluate(`JSON.stringify({
                tags: [...document.querySelectorAll('.parquet-viewer__list-item')]
                    .find(row => row.dataset.column === 'tags')?.getAttribute('aria-label') ?? null,
                meta: [...document.querySelectorAll('.parquet-viewer__list-item')]
                    .find(row => row.dataset.column === 'meta')?.getAttribute('aria-label') ?? null,
            })`),
      );
      expect(after.tags.includes("67% of the scanned rows are null or empty"), after.tags);
      expect(after.meta.includes("33% of the scanned rows are null or empty"), after.meta);
      return "one click fills every structured badge and the action disappears";
    },
  },
  {
    name: "parquet-profile-share-cache",
    async run({ page, base }) {
      await openParquet(page, base, "?nested=1&profile=1");
      await page.waitFor(`document.querySelectorAll('.parquet-viewer__list-null').length === 3`);
      await page.evaluate(`document.querySelector('.parquet-viewer__sider-scan')?.click()`);
      const scanned = await page.waitFor(
        `(() => {
        const badge = (name) => [...document.querySelectorAll('.parquet-viewer__list-item')]
            .find(row => row.dataset.column === name)
            ?.querySelector('.parquet-viewer__list-null')?.textContent ?? null;
        return badge('tags') === 'empty 67%' && badge('meta') === 'empty 33%';
      })()`,
        4000,
      );
      expect(scanned, "the first open did not produce the shares to cache");

      // The same document and fingerprint: the rail is answered from storage, no scan, no
      // action. The page is a fresh webview, so this is the persistence path, not React state.
      await openParquet(page, base, "?nested=1&profile=1", { keepShareCache: true });
      const cached = await page.waitFor(
        `(() => {
        const badge = (name) => [...document.querySelectorAll('.parquet-viewer__list-item')]
            .find(row => row.dataset.column === name)
            ?.querySelector('.parquet-viewer__list-null')?.textContent ?? null;
        return badge('tags') === 'empty 67%' && badge('meta') === 'empty 33%';
      })()`,
        2000,
      );
      expect(cached, "reopening the same file lost its cached shares");
      const noAction = await page.waitFor(`!document.querySelector('.parquet-viewer__sider-scan')`);
      expect(noAction, "the rail offered a scan although every share was cached");

      // A changed mtime means different bytes; the entry must not be reused.
      await openParquet(page, base, "?nested=1&profile=1&mtime=2", { keepShareCache: true });
      const invalidated = await page.waitFor(
        `(() => {
        const badge = (name) => [...document.querySelectorAll('.parquet-viewer__list-item')]
            .find(row => row.dataset.column === name)
            ?.querySelector('.parquet-viewer__list-null')?.textContent ?? null;
        return badge('tags') === 'null ?' && !!document.querySelector('.parquet-viewer__sider-scan');
      })()`,
        2000,
      );
      expect(invalidated, "a changed mtime reused a stale empty share");
      return "same fingerprint reuses the cache; changed mtime rescans";
    },
  },
  {
    name: "parquet-profile-silent-host",
    async run({ page, base }) {
      // No `profile=1`: the fake host never answers, so the rail must stay bare. A viewer that
      // paints `0%` from an absent answer would fail here.
      await openParquet(page, base, "?mixed=1");
      await new Promise((resolve) => setTimeout(resolve, 250));
      const state = json(
        await page.evaluate(`JSON.stringify({
                badges: document.querySelectorAll('.parquet-viewer__list-null').length,
                firstLabel: document.querySelector('.parquet-viewer__list-item')?.getAttribute('aria-label') ?? null,
            })`),
      );
      expect(state.badges === 0, `a silent host still produced ${state.badges} badge(s)`);
      expect(
        state.firstLabel && !state.firstLabel.includes("null"),
        `a silent host still claimed something about nulls: ${state.firstLabel}`,
      );
      // The same rule for the new nested hint: `null ?` is an answer too, so it may only appear
      // after the host has actually said the column is nested.
      await openParquet(page, base, "?nested=1");
      await new Promise((resolve) => setTimeout(resolve, 250));
      const nested = json(
        await page.evaluate(`JSON.stringify({
                badges: document.querySelectorAll('.parquet-viewer__list-null').length,
                scans: document.querySelectorAll('.parquet-viewer__sider-scan').length,
                tags: document.querySelector('.parquet-viewer__list-item[data-column="tags"]')?.getAttribute('aria-label') ?? null,
            })`),
      );
      expect(nested.badges === 0, `a silent host still produced ${nested.badges} nested badge(s)`);
      expect(
        nested.scans === 0,
        `a silent host still offered ${nested.scans} structured-scan action(s)`,
      );
      expect(
        nested.tags && !nested.tags.includes("scan"),
        `a silent host still offered a scan for tags: ${nested.tags}`,
      );
      return "no host answer, no number (scalar or nested)";
    },
  },
  {
    name: "parquet-profile-panel",
    docs: "parquet-profile.png",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1&profile=1");
      // The badge only exists once the host's profile answer has landed. Pressing `i` before that
      // reads as "no statistics" and shows the explicit scan button instead — a different screen,
      // and the top-N wait below then has nothing to wait for.
      const profiled = await page.waitFor(`!!document.querySelector('.parquet-viewer__list-null')`);
      expect(profiled, "the profile answer never rendered a null-share badge");
      // Keyboard path: focus the `active` field row and press `i`. Its real values are booleans
      // (200 false, 100 true in the 300-row fixture), which makes a truthful, readable top-N.
      await page.evaluate(`(() => {
        const row = [...document.querySelectorAll('.parquet-viewer__list-item')]
            .find(item => item.dataset.column === 'active');
        row.focus();
      })()`);
      // `i` reads the field cursor state set by the focus handler; give React a task to commit it.
      await new Promise((resolve) => setTimeout(resolve, 80));
      const opened = await page.evaluate(`(() => {
        const row = [...document.querySelectorAll('.parquet-viewer__list-item')]
            .find(item => item.dataset.column === 'active');
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
        return true;
      })()`);
      expect(opened, "could not focus the active field row");
      const ready = await page.waitFor(`!!document.querySelector('.parquet-viewer__profile')`);
      expect(ready, "the profile panel never opened");
      // The automatic scan is a round trip; wait for its result, not only for the shell.
      const scanned = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__profile-row').length === 2`,
      );
      expect(scanned, "the automatic scan produced no top-N");
      const panel = json(
        await page.evaluate(`JSON.stringify((() => {
          const root = document.querySelector('.parquet-viewer__profile');
          return {
            name: root.querySelector('.parquet-viewer__profile-name')?.textContent ?? null,
            values: [...root.querySelectorAll('.parquet-viewer__profile-value')].map(n => n.textContent),
            counts: [...root.querySelectorAll('.parquet-viewer__profile-count')].map(n => n.textContent),
            note: root.querySelector('.parquet-viewer__profile-note')?.textContent ?? null,
            nullShare: root.querySelector('.parquet-viewer__profile-null')?.textContent ?? null,
            range: root.querySelector('.parquet-viewer__profile-range')?.textContent ?? null,
            scanButton: [...root.querySelectorAll('button')].some(b => b.textContent.includes('Scan this column')),
          };
        })())`),
      );
      expect(panel.name === "active", `panel header is ${panel.name}`);
      expect(panel.values.length === 2, `panel shows ${panel.values.length} values`);
      // mixed.parquet: active = i % 3 === 0 over 300 rows → false ×200, true ×100.
      expect(
        panel.values[0] === "false" && panel.values[1] === "true",
        `top values are ${JSON.stringify(panel.values)}`,
      );
      expect(
        panel.counts[0] === "200" && panel.counts[1] === "100",
        `top counts are ${JSON.stringify(panel.counts)}`,
      );
      expect(panel.nullShare === "null 0%", `null share is ${panel.nullShare}`);
      expect(panel.range === "false … true", `profile range is ${panel.range}`);
      expect(panel.scanButton === false, "an available column still offered the manual scan");
      // The note has to admit how much of the file the scan covered.
      expect(panel.note.includes("Scanned 300 of 300"), `note is ${panel.note}`);
      expect(panel.note.includes("2 distinct"), `note is ${panel.note}`);
      // Esc closes and puts focus back on the row that opened it.
      await page.evaluate(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
      const closed = await page.waitFor(`!document.querySelector('.parquet-viewer__profile')`);
      expect(closed, "Escape did not close the panel");
      const focus = json(
        await page.evaluate(
          `JSON.stringify({ column: document.activeElement?.dataset?.column ?? null })`,
        ),
      );
      expect(focus.column === "active", `focus returned to ${focus.column}`);
      const profileButton = json(
        await page.evaluate(`JSON.stringify((() => {
          const button = document.querySelector('.parquet-viewer__profile-button');
          return {
            exists: !!button,
            disabled: button?.disabled ?? null,
            text: button?.innerText ?? '',
            label: button?.getAttribute('aria-label') ?? '',
          };
        })())`),
      );
      expect(
        profileButton.exists && profileButton.disabled === false,
        "the named Profile action for the active field is missing or disabled",
      );
      expect(
        /column profile/i.test(profileButton.text) && /\bi\b/i.test(profileButton.text),
        `the Profile action does not name itself and its shortcut: ${JSON.stringify(profileButton)}`,
      );
      expect(
        /active/.test(profileButton.label),
        `the Profile action does not name the active field: ${profileButton.label}`,
      );
      // Reopen through that visible named action (not the hidden i shortcut) and leave the
      // panel open: this scenario supplies the documentation screenshot.
      await page.evaluate(`document.querySelector('.parquet-viewer__profile-button')?.click()`);
      await page.waitFor(`document.querySelectorAll('.parquet-viewer__profile-row').length === 2`);
      const typography = json(
        await page.evaluate(`JSON.stringify((() => {
          const range = document.querySelector('.parquet-viewer__profile-range');
          const metric = document.querySelector('.parquet-viewer__profile-null');
          return {
            rangeSize: range ? parseFloat(getComputedStyle(range).fontSize) : 0,
            metricSize: metric ? parseFloat(getComputedStyle(metric).fontSize) : 0,
            rangeWrap: range ? getComputedStyle(range).whiteSpace : null,
          };
        })())`),
      );
      expect(
        typography.metricSize >= 11 && (typography.rangeSize === 0 || typography.rangeSize >= 11),
        `profile key readings are below 11px: ${JSON.stringify(typography)}`,
      );
      expect(
        typography.rangeWrap === null || typography.rangeWrap === "normal",
        "profile range still clips on one line",
      );
      return `top-N ${panel.values[0]} ×${panel.counts[0]} / ${panel.values[1]} ×${panel.counts[1]}, note admits coverage, Esc returns focus`;
    },
  },
  {
    name: "parquet-profile-missing-column",
    async run({ page, base }) {
      await openParquet(page, base, "?stats=1&profile=1");
      // The badges only exist once the host's profile answer has landed; clicking before that
      // reads as "no statistics" and would test a different screen than the one intended.
      const profiled = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-null').length >= 3`,
      );
      expect(profiled, "the profile answer never rendered the null-share badges");
      // Mouse path on the `active` badge: no statistics, so the scan must be asked for, not assumed.
      await page.evaluate(`(() => {
        const badges = document.querySelectorAll('.parquet-viewer__list-null');
        badges[2].click();
      })()`);
      const ready = await page.waitFor(`!!document.querySelector('.parquet-viewer__profile')`);
      expect(ready, "clicking a badge did not open the panel");
      const before = json(
        await page.evaluate(`JSON.stringify({
          name: document.querySelector('.parquet-viewer__profile-name')?.textContent ?? null,
          scanButton: [...document.querySelectorAll('.parquet-viewer__profile button')].some(b => b.textContent === 'Scan this column'),
          rows: document.querySelectorAll('.parquet-viewer__profile-row').length,
        })`),
      );
      expect(before.name === "active", `panel header is ${before.name}`);
      expect(before.scanButton === true, "a column without statistics started scanning on its own");
      expect(before.rows === 0, `a scan happened before it was asked for: ${before.rows} rows`);
      await page.evaluate(`[...document.querySelectorAll('.parquet-viewer__profile button')]
        .find(b => b.textContent === 'Scan this column')?.click()`);
      const scanned = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__profile-row').length === 2`,
      );
      expect(scanned, "the explicit scan never produced a top-N");
      const after = json(
        await page.evaluate(`JSON.stringify({
          values: [...document.querySelectorAll('.parquet-viewer__profile-value')].map(n => n.textContent),
          counts: [...document.querySelectorAll('.parquet-viewer__profile-count')].map(n => n.textContent),
        })`),
      );
      // Even a column whose statistics were stripped has real values behind it: active is
      // false ×200 / true ×100 (i % 3 === 0 over 300 rows).
      expect(
        after.values[0] === "false" && after.values[1] === "true",
        `active values after scan: ${JSON.stringify(after.values)}`,
      );
      expect(
        after.counts[0] === "200" && after.counts[1] === "100",
        `active counts after scan: ${JSON.stringify(after.counts)}`,
      );
      return "no statistics: explicit scan, then the column's real top-N and counts";
    },
  },
  {
    name: "parquet-profile-topn-per-column",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1&profile=1");
      const profiled = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-null').length === 4`,
      );
      expect(profiled, "the mixed profile badges never rendered");
      const inspect = async (column) => {
        await page.evaluate(`(() => {
          const row = [...document.querySelectorAll('.parquet-viewer__list-item')]
              .find(item => item.dataset.column === ${JSON.stringify(column)});
          row?.focus();
        })()`);
        // The schema's `i` handler reads the field-cursor state committed by onFocus.
        await new Promise((resolve) => setTimeout(resolve, 80));
        await page.evaluate(`(() => {
          const row = [...document.querySelectorAll('.parquet-viewer__list-item')]
              .find(item => item.dataset.column === ${JSON.stringify(column)});
          row?.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
        })()`);
        const ready = await page.waitFor(`(() => {
          const root = document.querySelector('.parquet-viewer__profile');
          return root?.querySelector('.parquet-viewer__profile-name')?.textContent === ${JSON.stringify(column)}
              && root.querySelectorAll('.parquet-viewer__profile-row').length > 0;
        })()`);
        expect(ready, `the ${column} profile never produced its scan`);
        const panel = json(
          await page.evaluate(`JSON.stringify((() => {
            const root = document.querySelector('.parquet-viewer__profile');
            return {
              values: [...root.querySelectorAll('.parquet-viewer__profile-value')].map(n => n.textContent),
              counts: [...root.querySelectorAll('.parquet-viewer__profile-count')].map(n => n.textContent),
              note: root.querySelector('.parquet-viewer__profile-note')?.textContent ?? null,
            };
          })())`),
        );
        await page.evaluate(
          `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`,
        );
        const closed = await page.waitFor(`!document.querySelector('.parquet-viewer__profile')`);
        expect(closed, `Escape did not close the ${column} profile`);
        return panel;
      };

      // Each column's top-N is its own values with real occurrence counts: not one canned list
      // returned for every column, and not counts borrowed from another column.
      const names = await inspect("name");
      expect(names.values.length === 10, `name top-N has ${names.values.length} rows`);
      expect(names.values[0] === "service-a-0", `name top value is ${names.values[0]}`);
      expect(
        names.values.every((value) => /^service-[a-z]-\d+$/.test(value ?? "")),
        `name top values are ${JSON.stringify(names.values)}`,
      );
      expect(
        names.counts.every((count) => count === "1"),
        `name counts are ${JSON.stringify(names.counts)}`,
      );
      expect(names.note.includes("300 distinct"), `name note is ${names.note}`);

      const scores = await inspect("score");
      expect(scores.values.length === 10, `score top-N has ${scores.values.length} rows`);
      expect(
        JSON.stringify(scores.values.slice(0, 4)) ===
          JSON.stringify(["-100", "100", "-99.99", "99.99"]),
        `score top values are ${JSON.stringify(scores.values)}`,
      );
      expect(
        JSON.stringify(scores.counts.slice(0, 4)) === JSON.stringify(["4", "4", "3", "3"]),
        `score top counts are ${JSON.stringify(scores.counts)}`,
      );
      expect(scores.note.includes("290 distinct"), `score note is ${scores.note}`);

      const ids = await inspect("id");
      expect(
        ids.values[0] === "1" && ids.values[1] === "10",
        `id top values are ${JSON.stringify(ids.values.slice(0, 2))}`,
      );
      expect(
        ids.counts.every((count) => count === "1"),
        `id counts are ${JSON.stringify(ids.counts)}`,
      );
      expect(ids.note.includes("300 distinct"), `id note is ${ids.note}`);
      return "top-N/counts follow each column's own fixture values (name, score, id)";
    },
  },
  {
    name: "parquet-clear-cache",
    async run({ page, base }) {
      await openParquet(page, base, "?mixed=1&profile=1");
      const measure = `(() => {
                const head = [...document.querySelectorAll('.parquet-table thead th')]
                    .find(th => (th.textContent ?? '').trim() === 'name');
                return { width: head ? Math.round(head.getBoundingClientRect().width) : null };
            })()`;
      const before = json(await page.evaluate(`JSON.stringify(${measure})`));
      expect(before.width !== null, "no NAME header");

      await page.evaluate(`(() => {
                const input = document.querySelector('.parquet-viewer__field-filter');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                setter.call(input, 'name');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      const filtered = await page.waitFor(
        `document.querySelector('.parquet-viewer__field-filter')?.value === 'name'`,
      );
      expect(filtered, "the filter did not accept the typed value");
      await clickNextPage(page);

      const dragged = await page.evaluate(`(() => {
                const head = [...document.querySelectorAll('.parquet-table thead th')]
                    .find(th => (th.textContent ?? '').trim() === 'name');
                const handle = head?.querySelector('.parquet-viewer__column-resizer');
                if (!handle) return false;
                const box = handle.getBoundingClientRect();
                const x = box.left + box.width / 2;
                const y = box.top + box.height / 2;
                const at = (px) => ({ clientX: px, clientY: y, bubbles: true, pointerId: 1, button: 0, buttons: 1 });
                handle.dispatchEvent(new PointerEvent('pointerdown', at(x)));
                handle.dispatchEvent(new PointerEvent('pointermove', at(x + 80)));
                handle.dispatchEvent(new PointerEvent('pointerup', at(x + 80)));
                return true;
            })()`);
      expect(dragged, "no resize handle on NAME");
      await new Promise((resolve) => setTimeout(resolve, 150));

      // Seed the legacy keys the clear must also remove; this file has no shares of its own.
      await page.evaluate(`(() => {
                localStorage.setItem('parquet-state:/mixed.parquet', JSON.stringify({ row: 100 }));
                localStorage.setItem('parquet-column-widths', JSON.stringify({ name: 140 }));
                localStorage.setItem('parquet-shares:demo:/mixed.parquet', JSON.stringify({
                    v: 1, size: 12345, mtimeMs: 1, ts: Date.now(),
                    shares: [{ name: 'name', scanned: 300, rowCount: 300, complete: true, nulls: 12, empties: 0, emptyRatio: 0.04 }],
                }));
            })()`);

      await page.evaluate(`window.postMessage({ type: 'clearParquetCache', content: {} }, '*')`);
      const cleared = await page.waitFor(
        `document.querySelector('.parquet-viewer__field-filter')?.value === ''
                    && document.querySelector('.parquet-viewer__sider-count')?.textContent === '4'`,
        20_000,
      );
      expect(cleared, "the open view did not clear its filter/sider");
      // The reset also restores the sider width, which changes the grid width and can change
      // rows-per-page. Read the page size after the reset, not before it: pinning the range to
      // the pre-reset size made this fail on CI viewports that differ from the local one.
      const expectedRange = rangeOf(await pageSize(page), 0, 300);
      const reset = await page.waitFor(
        `document.querySelector('.parquet-viewer__pager-info')?.innerText === ${JSON.stringify(expectedRange)}`,
        20_000,
      );
      expect(reset, "the page did not reset to the first screen");
      await new Promise((resolve) => setTimeout(resolve, 150));
      const after = json(await page.evaluate(`JSON.stringify(${measure})`));
      expect(
        after.width === before.width,
        `column width did not reset: ${after.width} vs ${before.width}`,
      );
      const storage = json(
        await page.evaluate(`JSON.stringify({
                    keys: Object.keys(localStorage).filter(k =>
                        k.startsWith('parquet-shares:') || k.startsWith('parquet-state:') || k === 'parquet-column-widths'),
                    ui: Object.keys(localStorage).filter(k => k.startsWith('parquet-ui:'))
                        .map(k => JSON.parse(localStorage.getItem(k))),
                })`),
      );
      expect(storage.keys.length === 0, `leftover parquet keys: ${storage.keys.join(",")}`);
      expect(
        storage.ui.every(
          (entry) => entry.fieldFilter === undefined && entry.columnWidths === undefined,
        ),
        `UI state survived the clear: ${JSON.stringify(storage.ui)}`,
      );
      return "clear resets filter/page/width and removes the stored keys";
    },
  },
  {
    name: "parquet-clear-cache-open",
    async run({ page, base }) {
      // Clear cache with no parquet view open sets a one-shot flag on the next open. Seed every
      // parquet key (and one JSONL key that must survive) before that open.
      await page.navigate(`${base}/stats`);
      await page.evaluate(`(() => {
                const now = Date.now();
                localStorage.setItem('parquet-ui:demo:/mixed.parquet', JSON.stringify({
                    v: 1, ts: now, fieldFilter: 'name', row: 60, columnWidths: { name: 300 },
                }));
                localStorage.setItem('parquet-shares:demo:/mixed.parquet', JSON.stringify({
                    v: 1, size: 12345, mtimeMs: 1, ts: now,
                    shares: [{ name: 'name', scanned: 300, rowCount: 300, complete: true, nulls: 12, empties: 0, emptyRatio: 0.04 }],
                }));
                localStorage.setItem('parquet-state:/mixed.parquet', JSON.stringify({ row: 60 }));
                localStorage.setItem('parquet-column-widths', JSON.stringify({ name: 300 }));
                localStorage.setItem('parquet-sider-width', '300');
                localStorage.setItem('jsonl-state:keep', '{"left":0}');
            })()`);
      await page.navigate(`${base}/harness-parquet?mixed=1&clearCache=1`);
      const ready = await page.waitFor(
        `!!document.querySelector('.parquet-viewer__cell') && !!document.querySelector('.parquet-table .ant-table-row')`,
      );
      expect(ready, "the viewer did not mount");
      const filterCleared = await page.waitFor(
        `document.querySelector('.parquet-viewer__field-filter')?.value === ''`,
      );
      expect(filterCleared, "the seeded filter survived the open-time clear");
      const siderDefault = await page.waitFor(
        `Math.round(document.querySelector('.parquet-viewer__sider')?.getBoundingClientRect().width ?? 0) === 260`,
      );
      expect(siderDefault, "the seeded sider width survived the open-time clear");
      const expectedRange = rangeOf(await pageSize(page), 0, 300);
      const pageReset = await page.waitFor(
        `document.querySelector('.parquet-viewer__pager-info')?.innerText === ${JSON.stringify(expectedRange)}`,
      );
      expect(pageReset, "the seeded row survived the open-time clear");

      const storage = json(
        await page.evaluate(`JSON.stringify({
                    objects: Object.keys(localStorage).filter(k =>
                        k.startsWith('parquet-shares:') || k.startsWith('parquet-state:') || k === 'parquet-column-widths'),
                    ui: Object.keys(localStorage).filter(k => k.startsWith('parquet-ui:'))
                        .map(k => JSON.parse(localStorage.getItem(k))),
                    sider: localStorage.getItem('parquet-sider-width'),
                    jsonl: localStorage.getItem('jsonl-state:keep'),
                })`),
      );
      expect(storage.objects.length === 0, `leftover parquet keys: ${storage.objects.join(",")}`);
      expect(
        storage.ui.every(
          (entry) => entry.fieldFilter === undefined && entry.columnWidths === undefined,
        ),
        `seeded UI state survived: ${JSON.stringify(storage.ui)}`,
      );
      expect(storage.sider === "260", `sider width is ${storage.sider}`);
      expect(storage.jsonl !== null, "Clear cache removed a JSONL key");
      return "open-time clear drops filter/page/width, keeps JSONL state";
    },
  },
  {
    name: "parquet-clear-cache-shares",
    async run({ page, base }) {
      await openParquet(page, base, "?nested=1&profile=1");
      const profiled = await page.waitFor(
        `document.querySelectorAll('.parquet-viewer__list-null').length === 3`,
      );
      expect(profiled, "the nested profile badges never rendered");
      await page.evaluate(`document.querySelector('.parquet-viewer__sider-scan')?.click()`);
      const scanned = await page.waitFor(
        `(() => {
                    const badge = (name) => [...document.querySelectorAll('.parquet-viewer__list-item')]
                        .find(row => row.dataset.column === name)
                        ?.querySelector('.parquet-viewer__list-null')?.textContent ?? null;
                    return badge('tags') === 'empty 67%' && badge('meta') === 'empty 33%';
                })()`,
        4000,
      );
      expect(scanned, "the batch scan did not produce shares to clear");
      const stored = await page.evaluate(
        `localStorage.getItem('parquet-shares:demo:/nested.parquet')`,
      );
      expect(stored !== null, "the shares were not cached before the clear");

      await page.evaluate(`window.postMessage({ type: 'clearParquetCache', content: {} }, '*')`);
      const cleared = await page.waitFor(
        `(() => {
                    const badge = (name) => [...document.querySelectorAll('.parquet-viewer__list-item')]
                        .find(row => row.dataset.column === name)
                        ?.querySelector('.parquet-viewer__list-null')?.textContent ?? null;
                    return badge('tags') === 'null ?' && badge('meta') === 'null ?'
                        && !!document.querySelector('.parquet-viewer__sider-scan');
                })()`,
        4000,
      );
      expect(cleared, "the shares survived the clear");
      const left = await page.evaluate(
        `localStorage.getItem('parquet-shares:demo:/nested.parquet')`,
      );
      expect(left === null, "the share cache key survived the clear");
      return "clear removes shares and brings back the structured scan action";
    },
  },
];
