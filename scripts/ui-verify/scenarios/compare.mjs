import { expect, json } from "../helpers.mjs";

/**
 * The comparison panel (ADR-0021). The fake host answers with a canned diff, so these scenarios
 * assert what the reader sees for each finding — not how the diff was computed (that is #59's
 * unit tests).
 */
async function openCompare(page, base, mode) {
  await page.navigate(`${base}/harness-route?route=compare&case=${mode}`);
  // `.compare-view` exists while the panel is still loading, so waiting for it waits for the
  // shell, not the answer. A group heading or the error line only appear once the payload has
  // been rendered — waiting for either is what keeps these scenarios from asserting on "Loading…".
  const ready = await page.waitFor(
    `!!document.querySelector('.compare-group-title, .compare-error')`,
  );
  if (!ready) {
    const state = await page.evaluate(
      `document.querySelector('.compare-view')?.innerText?.slice(0, 120) ?? '(no compare view)'`,
    );
    throw new Error(`the comparison never arrived; the panel still shows: ${state}`);
  }
}

/** Group titles, in the order they render. */
const groups = (page) =>
  page.evaluate(
    `JSON.stringify([...document.querySelectorAll('.compare-group-title')].map(n => n.textContent.replace(/\\d+$/, '').trim()))`,
  );

export default [
  {
    name: "compare-same-schema",
    async run({ page, base }) {
      await openCompare(page, base, "same");
      const state = json(
        await page.evaluate(`JSON.stringify({
                title: document.querySelector('.compare-title')?.innerText ?? null,
                groups: [...document.querySelectorAll('.compare-group-title')].map(n => n.textContent.trim()),
                rows: document.querySelectorAll('.compare-row').length,
                delta: document.querySelector('.compare-delta')?.textContent ?? null,
                toggle: !!document.querySelector('.compare-toggle input'),
                scope: document.querySelector('.compare-scope')?.textContent ?? null,
            })`),
      );
      // Same schema is one group, and the row-count line stays quiet when nothing moved.
      expect(state.groups.length === 1, `groups are ${JSON.stringify(state.groups)}`);
      expect(state.groups[0].startsWith("same"), `group is ${state.groups[0]}`);
      expect(state.rows === 2, `rendered ${state.rows} rows`);
      expect(state.delta === null, `a zero row delta still rendered ${state.delta}`);
      expect(state.toggle, "the only-changed toggle is missing");
      expect(
        state.scope ===
          "Only footer statistics are compared; row data and values are not compared.",
        `scope note is ${JSON.stringify(state.scope)}`,
      );
      expect(
        state.title.includes("orders-2026-11-11.parquet") &&
          state.title.includes("orders-2026-11-12.parquet"),
        `title is ${state.title}`,
      );
      return "same schema: one group, no delta, toggle present";
    },
  },
  {
    name: "compare-added-removed",
    docs: "parquet-compare.png",
    async run({ page, base }) {
      await openCompare(page, base, "added-removed");
      const state = json(
        await page.evaluate(`JSON.stringify({
                groups: [...document.querySelectorAll('.compare-group-title')].map(n => n.textContent.replace(/\\d+$/, '').trim()),
                rows: [...document.querySelectorAll('.compare-row')].map(row => ({
                    name: row.querySelector('.compare-name')?.textContent ?? null,
                    state: row.getAttribute('data-state'),
                    type: row.querySelector('.compare-type')?.textContent ?? null,
                })),
            })`),
      );
      // Findings first: added and removed come before same.
      expect(
        JSON.stringify(state.groups) === JSON.stringify(["added", "removed", "same"]),
        `groups are ${JSON.stringify(state.groups)}`,
      );
      expect(state.rows[0].name === "coupon", `first row is ${state.rows[0].name}`);
      expect(state.rows[0].state === "added", `coupon is ${state.rows[0].state}`);
      expect(state.rows[1].name === "legacy_note", `second row is ${state.rows[1].name}`);
      expect(state.rows[1].state === "removed", `legacy_note is ${state.rows[1].state}`);
      return "columns only one side has are grouped before unchanged ones";
    },
  },
  {
    name: "compare-type-changed",
    async run({ page, base }) {
      await openCompare(page, base, "type");
      const state = json(
        await page.evaluate(`JSON.stringify({
                type: [...document.querySelectorAll('.compare-row')]
                    .find(row => row.getAttribute('data-state') === 'type-changed')
                    ?.querySelector('.compare-type')?.textContent ?? null,
                nil: [...document.querySelectorAll('.compare-row')]
                    .find(row => row.getAttribute('data-state') === 'type-changed')
                    ?.querySelector('.compare-null')?.textContent ?? null,
            })`),
      );
      expect(state.type === "INT32 → DOUBLE", `type cell is ${state.type}`);
      // A type change still carries the null-share move; only the range is meaningless.
      expect(
        state.nil === "10,000 (1%) → 20,000 (2%) (+1%)",
        `null cell is ${JSON.stringify(state.nil)}`,
      );
      return `type cell "${state.type}", null cell "${state.nil}"`;
    },
  },
  {
    name: "compare-footer-scope-and-exact-nulls",
    async run({ page, base }) {
      await openCompare(page, base, "precision");
      const state = json(
        await page.evaluate(`JSON.stringify({
                scope: document.querySelector('.compare-scope')?.textContent ?? null,
                rows: [...document.querySelectorAll('.compare-row')].map(row => ({
                    name: row.querySelector('.compare-name')?.textContent ?? null,
                    state: row.getAttribute('data-state'),
                    nil: row.querySelector('.compare-null')?.textContent ?? null,
                    range: row.querySelector('.compare-range')?.textContent ?? null,
                })),
            })`),
      );
      expect(
        state.scope ===
          "Only footer statistics are compared; row data and values are not compared.",
        `scope note is ${JSON.stringify(state.scope)}`,
      );
      const byName = Object.fromEntries(state.rows.map((row) => [row.name, row]));
      const oneNull = byName.one_null;
      const manyNulls = byName.many_nulls;
      const ratioOnly = byName.ratio_only;
      const missingNulls = byName.missing_nulls;

      expect(
        oneNull?.state === "changed" &&
          oneNull.nil === "0 (0%) → 1 (0.0001%) (+0.0001%)" &&
          oneNull.range === "1 … 1000000 → 1 … 1000000",
        `one-null row is ${JSON.stringify(oneNull)}`,
      );
      expect(
        manyNulls?.state === "changed" && manyNulls.nil === "0 (0%) → 999 (0.0999%) (+0.0999%)",
        `999-null row is ${JSON.stringify(manyNulls)}`,
      );
      expect(
        ratioOnly?.state === "changed" && ratioOnly.nil === "25% → 25.0001% (+0.0001%)",
        `ratio-only row is ${JSON.stringify(ratioOnly)}`,
      );
      expect(
        missingNulls?.state === "uncomparable" && missingNulls.nil === "500 (50%) → –",
        `missing-null-stat row is ${JSON.stringify(missingNulls)}`,
      );
      return `one null "${oneNull.nil}"; 999 nulls "${manyNulls.nil}"; ratio-only "${ratioOnly.nil}"; missing "${missingNulls.nil}"`;
    },
  },
  {
    name: "compare-unreadable-side",
    async run({ page, base }) {
      await openCompare(page, base, "unreadable");
      const ready = await page.waitFor(`!!document.querySelector('.compare-error')`);
      expect(ready, "an unreadable side rendered no error");
      const text = json(
        await page.evaluate(`JSON.stringify(document.querySelector('.compare-error').textContent)`),
      );
      // The message has to name the side and the reason; "comparison failed" would not.
      expect(text.includes("right"), `error does not name the side: ${text}`);
      expect(text.includes("PAR1"), `error does not carry the reason: ${text}`);
      return "a bad side names itself and its reason";
    },
  },
  {
    name: "compare-row-count-moved",
    async run({ page, base }) {
      await openCompare(page, base, "rows");
      const state = json(
        await page.evaluate(`JSON.stringify({
                delta: document.querySelector('.compare-delta')?.textContent ?? null,
                counts: document.querySelector('.compare-counts')?.textContent ?? null,
                errors: document.querySelectorAll('.compare-error').length,
            })`),
      );
      // A row-count move is a finding in the header, not an error state on the panel.
      expect(state.errors === 0, "a row-count difference rendered as an error");
      expect(state.delta && state.delta.includes("5,000"), `delta is ${state.delta}`);
      expect(state.counts.includes("1,000,000"), `counts are ${state.counts}`);
      return `row delta reads "${state.delta}"`;
    },
  },
  {
    name: "compare-only-changed-toggle",
    async run({ page, base }) {
      await openCompare(page, base, "same");
      await page.evaluate(`document.querySelector('.compare-toggle input').click()`);
      const hidden = await page.waitFor(`document.querySelectorAll('.compare-group').length === 0`);
      expect(hidden, "the only-changed toggle left the unchanged group on screen");
      await page.evaluate(`document.querySelector('.compare-toggle input').click()`);
      const back = await page.waitFor(`document.querySelectorAll('.compare-group').length === 1`);
      expect(back, "switching the toggle back did not restore the group");
      return "only-changed hides the same group and restores it";
    },
  },
  {
    name: "compare-grouped-table-readability",
    async run({ page, base }) {
      await openCompare(page, base, "long");
      const state = json(
        await page.evaluate(`JSON.stringify({
                headers: [...document.querySelectorAll('.compare-table thead th')].map(th => ({
                    text: th.textContent.trim(),
                    size: parseFloat(getComputedStyle(th).fontSize),
                })),
                badges: document.querySelectorAll('.compare-badge').length,
                stateCells: document.querySelectorAll('.compare-row .compare-state').length,
                cellsPerRow: [...document.querySelectorAll('.compare-row')].map(row => row.querySelectorAll('td').length),
                groupTitle: {
                    text: document.querySelector('.compare-group-title')?.textContent.trim() ?? null,
                    size: parseFloat(getComputedStyle(document.querySelector('.compare-group-title')).fontSize),
                },
                sizes: Object.fromEntries(['compare-name', 'compare-type', 'compare-null', 'compare-range'].map(name => [
                    name,
                    parseFloat(getComputedStyle(document.querySelector('.compare-row .' + name)).fontSize),
                ])),
                states: [...document.querySelectorAll('.compare-row')].map(row => row.getAttribute('data-state')),
            })`),
      );
      // The group heading already carries the finding: no repeated per-row state column.
      expect(
        JSON.stringify(state.headers.map((h) => h.text)) ===
          JSON.stringify(["Column", "Type", "Null", "Range"]),
        `headers are ${JSON.stringify(state.headers.map((h) => h.text))}`,
      );
      expect(state.badges === 0, `rendered ${state.badges} repeated state badges`);
      expect(state.stateCells === 0, `rendered ${state.stateCells} repeated state cells`);
      expect(
        state.cellsPerRow.length > 0 && state.cellsPerRow.every((count) => count === 4),
        `row cell counts are ${JSON.stringify(state.cellsPerRow)}`,
      );
      expect(
        state.groupTitle.text?.startsWith("type changed") &&
          state.groupTitle.size >= 12 &&
          state.headers.every((h) => h.size >= 11.5) &&
          Object.values(state.sizes).every((size) => size >= 12),
        `type scale is group=${state.groupTitle.size} headers=${state.headers.map((h) => h.size).join("/")} cells=${JSON.stringify(state.sizes)}`,
      );
      expect(
        state.states.includes("type-changed") && state.states.includes("same"),
        `state attributes are ${JSON.stringify(state.states)}`,
      );
      return `4 columns, ${state.groupTitle.size}px group, ${state.headers[0].size}px headers, ${state.sizes["compare-null"]}px exact values`;
    },
  },
  {
    name: "compare-long-values-wrap-and-copy",
    async run({ page, base, setViewport }) {
      await openCompare(page, base, "long");
      const longName = "customer_billing_address_postal_code_normalized_v2";
      const expected = [
        longName,
        "DECIMAL(38, 9) → FIXED_LEN_BYTE_ARRAY(128)",
        "123,456 (12.3456%) → 246,913 (24.6913%) (+12.3457%)",
        "2026-01-01T00:00:00.000000Z … 2026-12-31T23:59:59.999999Z → 2025-06-15T12:30:45.123456Z … 2027-01-31T23:59:59.999999Z",
      ];
      const readRow = `(() => {
            const row = document.querySelector('.compare-row[data-state="type-changed"]');
            const view = document.querySelector('.compare-view');
            const cells = ['compare-name', 'compare-type', 'compare-null', 'compare-range'].map(name => {
                const node = row.querySelector('.' + name);
                const style = getComputedStyle(node);
                const rect = node.getBoundingClientRect();
                return {
                    name,
                    text: node.textContent,
                    title: node.getAttribute('title'),
                    scrollWidth: node.scrollWidth,
                    clientWidth: node.clientWidth,
                    whiteSpace: style.whiteSpace,
                    overflowWrap: style.overflowWrap,
                    fontSize: parseFloat(style.fontSize),
                    lineHeight: parseFloat(style.lineHeight),
                    height: rect.height,
                    right: rect.right,
                };
            });
            const copy = row.querySelector('.compare-copy');
            return JSON.stringify({
                cells,
                view: { clientWidth: view.clientWidth, scrollWidth: view.scrollWidth, right: view.getBoundingClientRect().right },
                table: { clientWidth: document.querySelector('.compare-table').clientWidth, scrollWidth: document.querySelector('.compare-table').scrollWidth },
                copy: copy ? {
                    tag: copy.tagName,
                    label: copy.getAttribute('aria-label'),
                    title: copy.getAttribute('title'),
                    tabIndex: copy.tabIndex,
                } : null,
            });
        })()`;
      const wide = json(await page.evaluate(readRow));
      expect(
        wide.cells.every((cell, index) => cell.text === expected[index]),
        `cell texts are ${JSON.stringify(wide.cells.map((cell) => cell.text))}`,
      );
      expect(
        wide.cells.every((cell) => cell.title === cell.text),
        `cell titles are ${JSON.stringify(wide.cells.map((cell) => cell.title))}`,
      );
      // Nothing is clipped: wrapped text fits its box and the table fits the page.
      expect(
        wide.cells.every(
          (cell) => cell.scrollWidth <= cell.clientWidth + 1 && cell.whiteSpace !== "nowrap",
        ),
        `clipped cells at 1500px: ${JSON.stringify(wide.cells.map((cell) => [cell.name, cell.scrollWidth, cell.clientWidth, cell.whiteSpace]))}`,
      );
      expect(
        wide.cells.every((cell) => cell.fontSize >= 12),
        `exact values render at ${wide.cells.map((cell) => cell.fontSize).join("/")}px`,
      );
      const range = wide.cells[3];
      expect(
        range.height > range.lineHeight * 1.5,
        `the long range did not wrap: ${range.height}px tall at line-height ${range.lineHeight}px`,
      );
      expect(
        wide.view.scrollWidth <= wide.view.clientWidth + 1 &&
          wide.table.scrollWidth <= wide.table.clientWidth + 1,
        `horizontal overflow: view ${wide.view.scrollWidth}/${wide.view.clientWidth}, table ${wide.table.scrollWidth}/${wide.table.clientWidth}`,
      );
      expect(
        wide.copy?.tag === "BUTTON" &&
          wide.copy.tabIndex >= 0 &&
          wide.copy.title === wide.copy.label,
        `copy button is ${JSON.stringify(wide.copy)}`,
      );
      expect(
        wide.copy.label.includes("Copy value") && wide.copy.label.includes(longName),
        `copy button name is ${wide.copy.label}`,
      );
      // Copying must hand over the full values, not the clipped presentation.
      await page.evaluate(`(() => {
            window.__copied = [];
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: { writeText: async (text) => { window.__copied.push(text); } },
            });
            const copy = document.querySelector('.compare-row[data-state="type-changed"] .compare-copy');
            copy.focus();
            window.__copyFocused = document.activeElement === copy;
            copy.click();
        })()`);
      const copied = json(
        await page.evaluate(`JSON.stringify({
                focused: window.__copyFocused,
                text: window.__copied?.[0] ?? null,
                status: document.querySelector('.compare-copy-live[role="status"]')?.textContent ?? null,
            })`),
      );
      expect(copied.focused, "the copy button could not take keyboard focus");
      expect(copied.text === expected.join("\t"), `copied text is ${JSON.stringify(copied.text)}`);
      const status = await page.waitFor(
        `(document.querySelector('.compare-copy-live[role="status"]')?.textContent ?? '').includes('Copied')`,
      );
      expect(status, `copy feedback is ${JSON.stringify(copied.status)}`);

      // An 800px window wraps instead of clipping: the same full text stays in the page.
      await setViewport(800, 800);
      await page.sleep(120);
      const narrow = json(await page.evaluate(readRow));
      expect(
        narrow.cells.every(
          (cell, index) => cell.text === expected[index] && cell.title === expected[index],
        ),
        "narrowing the window lost part of a value",
      );
      expect(
        narrow.cells.every(
          (cell) => cell.scrollWidth <= cell.clientWidth + 1 && cell.fontSize >= 12,
        ),
        `clipped cells at 800px: ${JSON.stringify(narrow.cells.map((cell) => [cell.name, cell.scrollWidth, cell.clientWidth, cell.fontSize]))}`,
      );
      expect(
        narrow.cells.every((cell) => cell.right <= narrow.view.right + 1) &&
          narrow.view.scrollWidth <= narrow.view.clientWidth + 1 &&
          narrow.table.scrollWidth <= narrow.table.clientWidth + 1,
        `horizontal overflow at 800px: view ${narrow.view.scrollWidth}/${narrow.view.clientWidth}, table ${narrow.table.scrollWidth}/${narrow.table.clientWidth}`,
      );
      return `full name/type/null/range wrap at 1500px and 800px; copy yields all ${copied.text.length} chars`;
    },
  },
];
