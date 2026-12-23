import { expect, json, openJson, setInput } from "../helpers.mjs";
import { describeFrames, framesOf, summarizeFrames } from "../frames.mjs";

/** Command-opened JSON preview: records, search, object roots, and the non-happy states. */
export default [
  {
    name: "json-records",
    docs: "json-records.png",
    async run({ page, base }) {
      await openJson(page, base);
      const treeReady = await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`);
      expect(treeReady, "record 0 never rendered its tree");
      const initial = json(
        await page.evaluate(`JSON.stringify({
          file: document.querySelector('.jsonl-file-name')?.innerText ?? null,
          meta: document.querySelector('.jsonl-meta')?.innerText ?? null,
          rows: document.querySelectorAll('.json-record').length,
          first: document.querySelector('.json-record')?.innerText ?? null,
          index: document.querySelector('.jsonl-detail__index')?.innerText ?? null,
          tree: !!document.querySelector('.jsonl-detail__tree'),
          actionInBottomBar: !!document.querySelector('.jsonl-bottombar .jsonl-detail__header'),
        })`),
      );
      expect(initial.file === "records.json", `unexpected file name: ${initial.file}`);
      expect(/5 records/.test(initial.meta ?? ""), `missing record count: ${initial.meta}`);
      expect(initial.rows >= 5, `record rail rendered ${initial.rows} rows`);
      expect(/\[0\]/.test(initial.first ?? ""), `first row has no index: ${initial.first}`);
      expect(initial.index === "[0]", `unexpected first selection: ${initial.index}`);
      expect(initial.tree, "record 0 rendered no tree");
      expect(initial.actionInBottomBar, "detail actions are not in the bottom bar");

      await page.evaluate(`document.querySelectorAll('.json-record')[2]?.dispatchEvent(
        new MouseEvent('click', { bubbles: true }))`);
      const moved = await page.waitFor(`(() => {
        const index = document.querySelector('.jsonl-detail__index')?.innerText;
        return index === '[2]' && !!document.querySelector('.jsonl-detail__tree');
      })()`);
      expect(moved, "selecting record 2 did not load its tree");
      return `${initial.rows} visible rows, ${initial.meta}`;
    },
  },
  {
    name: "json-record-search-highlight",
    docs: "json-search.png",
    async run({ page, base }) {
      await openJson(page, base);
      await page.evaluate(setInput(".jsonl-search input", "alpha"));
      const status = await page.waitFor(
        `!!document.querySelector('.json-search-row') || !!document.querySelector('.jsonl-search-status')`,
      );
      expect(status, "search rail never rendered");
      const settled = await page.waitFor(`(() => {
        const rows = document.querySelectorAll('.json-search-row').length;
        const text = document.querySelector('.jsonl-search-status')?.innerText ?? '';
        return rows > 0 && /match/.test(text) && !text.includes('Searching');
      })()`);
      expect(settled, "search results never settled");
      const before = json(
        await page.evaluate(
          `JSON.stringify({ rows: document.querySelectorAll('.json-search-row').length, status: document.querySelector('.jsonl-search-status')?.innerText ?? null })`,
        ),
      );
      expect(before.rows >= 1, `no search result rows: ${before.rows}`);
      // The stub's batches carry JsonArrayAdapter's semantics: `count` is occurrences inside
      // one record, `matches` is the cumulative occurrence total, and `scanned`/`total` are
      // character offsets in the whole document (`total` equals byteSize for this ASCII file).
      const protocol = json(
        await page.evaluate(`JSON.stringify((() => {
          const info = window.__bridge.deliveredOf('jsonInfo')[0]?.content ?? null;
          const batches = window.__bridge.deliveredOf('jsonSearchBatch').map(entry => entry.content);
          const last = batches[batches.length - 1] ?? null;
          return {
            byteSize: info?.byteSize ?? null,
            records: batches.flatMap(batch => batch.records),
            final: last ? { scanned: last.scanned, total: last.total, matches: last.matches, done: last.done } : null,
            counts: [...document.querySelectorAll('.json-search-row__count')].map(n => n.innerText),
            status: document.querySelector('.jsonl-search-status')?.innerText ?? '',
            rows: document.querySelectorAll('.json-search-row').length,
          };
        })())`),
      );
      expect(
        JSON.stringify(protocol.records.map((record) => [record.index, record.count])) ===
          JSON.stringify([
            [0, 2],
            [3, 2],
          ]),
        `alpha occurs twice in records 0 and 3: ${JSON.stringify(protocol.records)}`,
      );
      expect(
        protocol.final?.done === true &&
          protocol.final.total === protocol.byteSize &&
          protocol.byteSize > 0 &&
          protocol.final.scanned === protocol.final.total,
        `search offsets do not describe the whole document: ${JSON.stringify(protocol.final)} / byteSize ${protocol.byteSize}`,
      );
      expect(
        protocol.final?.matches === 4,
        `matches must count occurrences, not records: ${JSON.stringify(protocol.final)}`,
      );
      expect(
        JSON.stringify(protocol.counts) === JSON.stringify(["2", "2"]),
        `per-record rail counts are ${JSON.stringify(protocol.counts)}`,
      );
      expect(
        protocol.rows === 2 && /^2 match/.test(protocol.status),
        `top status counts matched records, not occurrences: ${protocol.status}`,
      );
      await page.evaluate(
        `document.querySelector('.json-search-row')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const highlighted = await page.waitFor(
        `document.querySelectorAll('.jsonl-detail__tree .jsonl-hit').length > 0`,
      );
      expect(highlighted, "selecting a search result did not highlight the tree");
      const state = json(
        await page.evaluate(`JSON.stringify({
          index: document.querySelector('.jsonl-detail__index')?.innerText ?? null,
          hits: document.querySelectorAll('.jsonl-detail__tree .jsonl-hit').length,
          selected: document.querySelectorAll('.ant-tree-node-selected').length,
        })`),
      );
      expect(state.index === "[0]", `unexpected selected record: ${state.index}`);
      expect(
        state.hits === protocol.records[0]?.count,
        `the tree highlighted ${state.hits} occurrences but the rail reported ${protocol.records[0]?.count}`,
      );
      expect(state.selected > 0, "the matching row was not selected");
      return `${before.rows} result rows, ${state.hits} marks`;
    },
  },
  {
    name: "json-value-panel-show-full-entry",
    async run({ page, base }) {
      await openJson(page, base);
      const treeReady = await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`);
      expect(treeReady, "record 0 never rendered its tree");
      await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find(node => node.querySelector('.jsonl-val--string'));
                row?.querySelector('.ant-tree-node-content-wrapper')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const bar = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__toggle')`);
      expect(bar, "selecting a string field did not show the value bar");
      const collapsed = json(
        await page.evaluate(`JSON.stringify((() => {
                const toggle = document.querySelector('.jsonl-valuebar__toggle');
                const label = toggle?.querySelector('.jsonl-valuebar__toggle-label');
                return {
                    label: label?.innerText ?? null,
                    expanded: toggle?.getAttribute('aria-expanded') ?? null,
                    labelHeight: label?.getBoundingClientRect().height ?? 0,
                    body: !!document.querySelector('.jsonl-valuebar__body'),
                };
            })())`),
      );
      expect(
        collapsed.label === "Show full value" && collapsed.expanded === "false",
        `JSON collapsed value entry is ${JSON.stringify(collapsed)}`,
      );
      expect(collapsed.labelHeight > 0, "the collapsed JSON full-value label is invisible");
      expect(!collapsed.body, "the JSON value body rendered while collapsed");
      await page.evaluate(`document.querySelector('.jsonl-valuebar__toggle-label')?.click()`);
      const opened = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__scroll')`);
      expect(opened, "the visible JSON Show full value label did not open the panel");
      const expanded = json(
        await page.evaluate(`JSON.stringify((() => {
                const toggle = document.querySelector('.jsonl-valuebar__toggle');
                const controls = toggle?.getAttribute('aria-controls');
                return {
                    expanded: toggle?.getAttribute('aria-expanded') ?? null,
                    body: controls ? document.getElementById(controls)?.className ?? null : null,
                    label: toggle?.querySelector('.jsonl-valuebar__toggle-label')?.innerText ?? null,
                };
            })())`),
      );
      expect(
        expanded.expanded === "true" &&
          (expanded.body ?? "").includes("jsonl-valuebar__body") &&
          expanded.label === "Collapse value",
        `JSON expanded value entry is ${JSON.stringify(expanded)}`,
      );
      return "JSON preview shares the visible collapsed Show full value entry and aria-controls";
    },
  },
  {
    name: "json-record-list-is-virtual",
    async run({ page, base }) {
      await openJson(page, base, "array", "&records=500");
      const initial = await page.evaluate(`document.querySelectorAll('.json-record').length`);
      expect(initial > 0 && initial < 100, `record rail rendered ${initial} rows for 500 records`);
      await page.evaluate(`(() => {
        const list = document.querySelector('.json-record-list');
        if (!list) return;
        list.scrollTop = 400 * 28;
        list.dispatchEvent(new Event('scroll', { bubbles: false }));
      })()`);
      const scrolled = await page.waitFor(`!![...document.querySelectorAll('.json-record')]
        .find(row => (row.innerText || '').includes('[400]'))`);
      expect(scrolled, "record 400 never rendered after scrolling");
      const count = await page.evaluate(`document.querySelectorAll('.json-record').length`);
      expect(count < 100, `virtual list rendered ${count} rows after scrolling`);
      return `${initial} initial rows, ${count} after scroll`;
    },
  },
  {
    name: "json-object-root-search",
    async run({ page, base }) {
      await openJson(page, base, "object");
      const mounted = await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`);
      expect(mounted, "object root rendered no tree");
      const railBefore = await page.evaluate(`!!document.querySelector('.json-record-list')`);
      expect(!railBefore, "object root wrongly rendered a record rail");
      await page.evaluate(setInput(".jsonl-search input", "get"));
      const rows = await page.waitFor(`document.querySelectorAll('.json-search-row').length > 0`);
      expect(rows, "object-root search rendered no paths");
      await page.evaluate(
        `document.querySelector('.json-search-row')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      const highlighted = await page.waitFor(
        `document.querySelectorAll('.jsonl-detail__tree .jsonl-hit').length > 0`,
      );
      expect(highlighted, "object-root path result did not highlight the tree");
      const state = json(
        await page.evaluate(
          `JSON.stringify({ rows: document.querySelectorAll('.json-search-row').length, hits: document.querySelectorAll('.jsonl-detail__tree .jsonl-hit').length })`,
        ),
      );
      expect(state.hits > 0, "no object-root marks");
      return `${state.rows} paths, ${state.hits} marks`;
    },
  },
  {
    name: "json-buffer-label",
    async run({ page, base }) {
      await openJson(page, base, "array", "&buffer=1");
      const label = await page.evaluate(
        `document.querySelector('.json-buffer')?.innerText ?? null`,
      );
      expect(/unsaved editor buffer/i.test(label ?? ""), `unexpected buffer label: ${label}`);
      return label;
    },
  },
  {
    name: "json-invalid-state",
    async run({ page, base }) {
      await openJson(page, base, "invalid");
      const state = json(
        await page.evaluate(`JSON.stringify({
          title: document.querySelector('.json-preview__state-title')?.innerText ?? null,
          text: document.querySelector('.json-preview__state')?.innerText ?? null,
          records: document.querySelectorAll('.json-record').length,
        })`),
      );
      expect(state.title === "invalid JSON", `unexpected invalid title: ${state.title}`);
      expect(/line 3, column 7/.test(state.text ?? ""), `missing line/column: ${state.text}`);
      expect(state.records === 0, "an invalid root rendered records");
      return state.title;
    },
  },
  {
    name: "json-too-large-state",
    async run({ page, base }) {
      await openJson(page, base, "too-large");
      const state = json(
        await page.evaluate(`JSON.stringify({
          title: document.querySelector('.json-preview__state-title')?.innerText ?? null,
          text: document.querySelector('.json-preview__state')?.innerText ?? null,
        })`),
      );
      expect(/too large/.test(state.title ?? ""), `unexpected too-large title: ${state.title}`);
      expect(
        /100/.test(state.text ?? "") && /20/.test(state.text ?? ""),
        `limits missing: ${state.text}`,
      );
      return state.title;
    },
  },
  {
    name: "json-empty-array",
    async run({ page, base }) {
      await openJson(page, base, "empty");
      const state = json(
        await page.evaluate(`JSON.stringify({
          title: document.querySelector('.json-preview__state-title')?.innerText ?? null,
          records: document.querySelectorAll('.json-record').length,
        })`),
      );
      expect(state.title === "No records", `unexpected empty title: ${state.title}`);
      expect(state.records === 0, "empty array rendered record rows");
      return state.title;
    },
  },
  {
    name: "json-preview-lazy-array",
    async run({ page, base }) {
      await openJson(page, base, "array", "&nested=1");
      const ready = await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`);
      expect(ready, "the nested record never rendered");
      const before = json(
        await page.evaluate(`JSON.stringify({
                    keys: [...document.querySelectorAll('.jsonl-detail__tree .jsonl-key')]
                        .map((node) => node.textContent.trim()),
                })`),
      );
      const zeros = before.keys.filter((key) => key === "[0]").length;
      const ones = before.keys.filter((key) => key === "[1]").length;
      expect(
        zeros >= 2 && ones >= 2,
        `the expanded content array rendered no children: ${before.keys.join(", ")}`,
      );
      const clicked = await page.evaluate(`(() => {
                const rows = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')];
                const contentAt = rows.findIndex((node) =>
                    node.querySelector('.jsonl-key')?.textContent?.trim() === 'content');
                const row = rows.slice(contentAt + 1).find((node) =>
                    node.querySelector('.jsonl-key')?.textContent?.trim() === '[0]'
                        && node.querySelector('.ant-tree-switcher_close'));
                row?.querySelector('.ant-tree-switcher_close')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return !!row;
            })()`);
      expect(clicked, "content[0] was not rendered as a collapsed child");
      const fields = await page.waitFor(
        `[...document.querySelectorAll('.jsonl-detail__tree .jsonl-key')]
                    .some((node) => node.textContent.trim() === 'image_url')`,
      );
      expect(fields, "expanding content[0] in the JSON preview rendered no fields");
      return "JSON preview: lazy content array and its child object render";
    },
  },
  {
    name: "json-preview-frames-record",
    async run({ page, base }) {
      await openJson(page, base, "array", "&records=200");
      const ready = await page.waitFor(`document.querySelectorAll('.json-record').length >= 20`);
      expect(ready, "the record rail rendered fewer than 20 rows");
      await page.clearFrames();
      const switched = await page.evaluate(`(async () => {
                const rows = [...document.querySelectorAll('.json-record')];
                const targets = rows.slice(0, 20);
                for (const row of targets) {
                    row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                    await new Promise((resolve) => setTimeout(resolve, 60));
                }
                return targets.length;
            })()`);
      expect(switched === 20, `only ${switched} record rows were clicked`);
      return describeFrames(
        summarizeFrames(await framesOf(page), "20 record switches"),
        "Record switches re-parse one record and rebuild the tree; check the window size and the lazy depth.",
      );
    },
  },
];
