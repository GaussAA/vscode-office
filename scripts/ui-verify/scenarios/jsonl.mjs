import {
  expect,
  json,
  jumpJsonl,
  openEmptyJsonl,
  openJsonl,
  setInput,
  unexpected,
} from "../helpers.mjs";
import { describeFrames, framesOf, summarizeFrames } from "../frames.mjs";

/** 19 scenario(s); the runner concatenates these lists. */
export default [
  {
    name: "jsonl-directory",
    docs: "jsonl-two-pane.png",
    async run({ page, base }) {
      await openJsonl(page, base);
      const state = json(
        await page.evaluate(`JSON.stringify({
                file: document.querySelector('.jsonl-file-name')?.innerText ?? null,
                meta: document.querySelector('.jsonl-meta')?.innerText ?? null,
                index: document.querySelector('.jsonl-detail__index')?.innerText ?? null,
                rows: document.querySelectorAll('.jsonl-index__tree .ant-tree-treenode').length,
                actionInBottomBar: !!document.querySelector('.jsonl-bottombar .jsonl-detail__header'),
                toolbarBorder: getComputedStyle(document.querySelector('.jsonl-toolbar')).borderBottomWidth,
            })`),
      );
      expect(state.file === "events.jsonl", `unexpected file name: ${state.file}`);
      expect(state.rows >= 10, `directory rendered ${state.rows} rows`);
      expect(state.index === "L1", `unexpected first selection: ${state.index}`);
      expect(/entries/.test(state.meta ?? ""), `missing entry count: ${state.meta}`);
      expect(state.actionInBottomBar, "detail actions are not in the bottom bar");
      expect(state.toolbarBorder === "0px", `toolbar border: ${state.toolbarBorder}`);
      return `${state.rows} rows, ${state.meta}`;
    },
  },
  {
    name: "jsonl-hit-centred-summary",
    async run({ page, base }) {
      await openJsonl(page, base);
      await page.evaluate(`(() => {
                const input = document.querySelector('.jsonl-search input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                input.focus();
                setter.call(input, 'tail-marker');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      await page.waitFor(`!!document.querySelector('.jsonl-index .jsonl-hit')`);
      await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-index__tree .ant-tree-treenode')]
                    .find(node => /tail-marker/.test(node.innerText));
                row?.querySelector('.ant-tree-node-content-wrapper')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const centred = await page.waitFor(
        `[...document.querySelectorAll('.jsonl-detail__tree .jsonl-val')].some(node => (node.textContent ?? '').includes('tail-marker'))`,
      );
      expect(centred, "the selected entry's tree never showed a summary containing the hit");
      const state = json(
        await page.evaluate(`JSON.stringify((() => {
                const leaves = [...document.querySelectorAll('.jsonl-detail__tree .jsonl-val')]
                    .map(node => node.textContent ?? "");
                const hit = leaves.find(text => text.includes('tail-marker')) ?? "";
                return {
                    hit,
                    lead: hit.startsWith('"…'),
                    marks: document.querySelectorAll('.jsonl-detail__tree mark.jsonl-hit').length,
                };
            })())`),
      );
      expect(state.hit.length > 0, "no value summary contains the search hit");
      expect(state.lead, `summary does not start at the hit window: ${state.hit.slice(0, 40)}`);
      expect(state.marks > 0, "the tree row does not mark the hit");
      return `hit-centred summary (${state.hit.length} chars), ${state.marks} mark(s)`;
    },
  },
  {
    name: "jsonl-big-entry-stays-single-line",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 14);
      const state = json(
        await page.evaluate(`JSON.stringify({
                tree: !!document.querySelector('.jsonl-detail__tree'),
                wrapClass: document.querySelectorAll('.jsonl-val--wrap').length,
                rows: document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode').length,
            })`),
      );
      expect(state.tree, "big entry rendered no tree");
      expect(state.wrapClass === 0, `wrap mode still rendered ${state.wrapClass} values`);
      expect(state.rows > 0, "the virtual tree rendered no rows");
      return `${state.rows} fixed-height rows, no wrap mode`;
    },
  },
  {
    name: "jsonl-search",
    async run({ page, base }) {
      await openJsonl(page, base);
      await page.evaluate(`(() => {
                const input = document.querySelector('.jsonl-search input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                input.focus();
                setter.call(input, 'id');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      const sawStatus = await page.waitFor(`!!document.querySelector('.jsonl-search-status')`);
      expect(sawStatus, "search status never appeared");
      const sawHits = await page.waitFor(`document.querySelectorAll('.jsonl-hit').length > 0`);
      expect(sawHits, "no match highlighting rendered");
      // Settled means: a match count, and no longer "Searching…".
      const settled = await page.waitFor(`(() => {
                const text = document.querySelector('.jsonl-search-status')?.innerText ?? '';
                return /\\d+ match/.test(text) && !text.includes('Searching');
            })()`);
      expect(settled, "search status never settled on a match count");
      const state = json(
        await page.evaluate(`JSON.stringify({
                status: document.querySelector('.jsonl-search-status')?.innerText ?? null,
                hits: document.querySelectorAll('.jsonl-hit').length,
            })`),
      );
      expect(/(\d+) match/.test(state.status ?? ""), `unexpected status: ${state.status}`);
      expect(state.hits > 0, "no match highlighting rendered");
      // Same batch semantics as JsonlAdapter: scanned/total are line counts, matches is the
      // cumulative number of matched lines, and no entry is delivered before the line it is on
      // has been scanned.
      const protocol = json(
        await page.evaluate(`JSON.stringify((() => {
                const info = window.__bridge.deliveredOf('jsonlInfo')[0]?.content ?? null;
                const batches = window.__bridge.deliveredOf('jsonlSearchBatch').map(entry => entry.content);
                return {
                    lineCount: info?.lineCount ?? null,
                    batches: batches.map(b => ({
                        scanned: b.scanned,
                        total: b.total,
                        matches: b.matches,
                        done: b.done,
                        entries: b.entries.map(entry => entry.index),
                    })),
                };
            })())`),
      );
      expect(
        protocol.lineCount > 0 && protocol.batches.length >= 2,
        `expected line-counted batches, got ${JSON.stringify(protocol)}`,
      );
      let delivered = 0;
      for (const batch of protocol.batches) {
        delivered += batch.entries.length;
        expect(
          batch.total === protocol.lineCount,
          `batch total is ${batch.total}, lines ${protocol.lineCount}`,
        );
        expect(
          batch.matches === delivered,
          `batch matches ${batch.matches} after ${delivered} delivered entries`,
        );
        expect(
          batch.entries.every((index) => index >= 0 && index < batch.scanned),
          `entries ${JSON.stringify(batch.entries)} arrived before the scanned cursor ${batch.scanned}`,
        );
      }
      const finalBatch = protocol.batches.at(-1);
      expect(
        finalBatch.done === true &&
          finalBatch.scanned === protocol.lineCount &&
          finalBatch.total === protocol.lineCount,
        `the final batch did not cover every line: ${JSON.stringify(finalBatch)}`,
      );
      expect(
        state.status?.startsWith(`${delivered} match`) ?? false,
        `status "${state.status}" does not match ${delivered} delivered entries`,
      );
      return `${state.status}, ${state.hits} highlighted runs, ${delivered} entries across ${protocol.batches.length} batches`;
    },
  },
  {
    name: "jsonl-search-hit-kind",
    async run({ page, base }) {
      // Issue #3, the "distinguish a key hit from a value hit" half. The substring scan cannot
      // say which; the matched line is parsed anyway to derive its label, so the badge costs
      // nothing extra. `key` and `value` are structure, not prose — untranslated, like LIST.
      const search = async (needle, kind) => {
        await page.evaluate(`(() => {
                    const input = document.querySelector('.jsonl-search input');
                    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                    input.focus();
                    setter.call(input, ${JSON.stringify(needle)});
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                })()`);
        await page.waitFor(
          `(() => {
                    const text = document.querySelector('.jsonl-search-status')?.innerText ?? '';
                    return /\\d+ match/.test(text) && !text.includes('Searching');
                })()`,
          8000,
        );
        // The status settles a tick before the rows do; wait for the badge this query must produce.
        const shown = await page.waitFor(
          `document.querySelectorAll('.jsonl-chip--hit-${kind}').length > 0`,
          8000,
        );
        expect(shown, `no .jsonl-chip--hit-${kind} rendered for "${needle}"`);
        return json(
          await page.evaluate(`JSON.stringify({
                        badges: [...document.querySelectorAll('.jsonl-chip--hit')].map((chip) => chip.innerText.trim()),
                    })`),
        );
      };

      await openJsonl(page, base);
      // `id`/`name`/`tags` are keys in every fixture line; `processed` appears only inside values.
      const keyHits = await search("id", "key");
      expect(
        keyHits.badges.every((badge) => !badge.includes("value")),
        `a key-only query was labelled as a value hit: ${JSON.stringify(keyHits.badges)}`,
      );
      const valueHits = await search("processed", "value");
      expect(
        valueHits.badges.every((badge) => badge.includes("value")),
        `a value-only query was not labelled as a value hit: ${JSON.stringify(valueHits.badges)}`,
      );

      return `key query → ${keyHits.badges.length} key chips, value query → ${valueHits.badges.length} value chips`;
    },
  },
  {
    name: "jsonl-empty",
    async run({ page, base }) {
      await openEmptyJsonl(page, base);
      const state = json(
        await page.evaluate(`JSON.stringify({
                meta: document.querySelector('.jsonl-meta')?.innerText ?? null,
                empty: document.querySelector('.jsonl-empty--viewer')?.innerText ?? null,
                split: !!document.querySelector('.jsonl-splitter'),
                bar: !!document.querySelector('.jsonl-bottombar'),
                jumpDisabled: document.querySelector('.jsonl-jump input')?.disabled ?? null,
                goDisabled: [...document.querySelectorAll('.jsonl-toolbar button')]
                    .find(b => b.textContent.trim() === 'Go')?.disabled ?? null,
            })`),
      );
      expect(/0 entries/.test(state.meta ?? ""), `unexpected empty meta: ${state.meta}`);
      expect(state.empty === "No entries", `unexpected empty state: ${state.empty}`);
      expect(!state.split, "empty file still rendered a two-pane split");
      expect(!state.bar, "empty file still rendered a bottom bar");
      expect(state.jumpDisabled === true, "jump accepted input with no lines");
      expect(state.goDisabled === true, "Go stayed enabled with no lines");
      return "empty file: one empty state, no row identity, jump disabled";
    },
  },
  {
    name: "jsonl-no-matches",
    async run({ page, base }) {
      await openJsonl(page, base);
      await page.evaluate(`(() => {
                const input = document.querySelector('.jsonl-search input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                input.focus();
                setter.call(input, 'zzzz-no-such-entry');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      const status = await page.waitFor(`(() => {
                const text = document.querySelector('.jsonl-search-status')?.innerText ?? '';
                return text.includes('No matches');
            })()`);
      expect(status, "no-match status never settled");
      const state = json(
        await page.evaluate(`JSON.stringify({
                status: document.querySelector('.jsonl-search-status')?.innerText ?? null,
                left: document.querySelector('.jsonl-index .jsonl-empty')?.innerText ?? null,
                hits: document.querySelectorAll('.jsonl-hit').length,
            })`),
      );
      expect(state.left === "No matches", `directory empty state is ${state.left}`);
      expect(state.hits === 0, `unexpected ${state.hits} highlighted hits`);
      return "no matches: status + empty directory";
    },
  },
  {
    name: "jsonl-invalid-entry",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 3);
      const state = json(
        await page.evaluate(`JSON.stringify({
                error: document.querySelector('.jsonl-detail__error .jsonl-chip--error')?.innerText ?? null,
                raw: document.querySelector('.jsonl-detail__error .jsonl-detail__raw')?.innerText ?? null,
                chip: document.querySelector('.jsonl-detail__header .jsonl-chip--error')?.innerText ?? null,
            })`),
      );
      expect(
        /Invalid JSON/i.test(state.error ?? ""),
        `missing invalid-JSON explanation: ${state.error}`,
      );
      expect(/broken/.test(state.raw ?? ""), "invalid raw line was not shown");
      expect(/^invalid/.test(state.chip ?? ""), `directory/bottom chip is ${state.chip}`);
      return "invalid line: error chip + raw text";
    },
  },
  {
    name: "jsonl-too-large",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 11);
      const state = json(
        await page.evaluate(`JSON.stringify({
                warn: document.querySelector('.jsonl-detail__error .jsonl-chip--warn')?.innerText ?? null,
                directory: document.querySelector('.jsonl-index .jsonl-chip--warn')?.innerText ?? null,
                raw: document.querySelector('.jsonl-detail__error .jsonl-detail__raw')?.innerText.length ?? 0,
            })`),
      );
      expect(/too large/i.test(state.warn ?? ""), `missing too-large explanation: ${state.warn}`);
      expect(
        /too large/i.test(state.directory ?? ""),
        `missing directory warn chip: ${state.directory}`,
      );
      // ADR-0030: the body is a 120-character summary; the raw text lives in the value panel.
      expect(state.raw === 120, `too-large body is ${state.raw} chars, not the 120 summary`);
      await page.evaluate(`(() => {
                const detail = document.querySelector('.jsonl-detail');
                detail.focus();
                detail.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            })()`);
      const opened = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__scroll')`);
      expect(opened, "the error line got no value panel");
      const panel = json(
        await page.evaluate(`JSON.stringify({
                chars: document.querySelector('.jsonl-valuebar__scroll')?.textContent.length ?? 0,
                path: document.querySelector('.jsonl-valuebar__path')?.innerText ?? null,
            })`),
      );
      expect(panel.chars === 1_000_000, `error panel shows ${panel.chars} characters`);
      expect(panel.path === "L11", `error panel path is ${panel.path}`);
      return "too-large: 120-char body, 1,000,000-character panel";
    },
  },
  {
    name: "jsonl-long-value-panel",
    docs: "jsonl-value-panel.png",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 14);
      await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find(node => node.innerText.startsWith('longValue'));
                row?.querySelector('.ant-tree-node-content-wrapper')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const opened = await page.waitFor(`!!document.querySelector('.jsonl-valuebar')`);
      expect(opened, "selecting a string row did not open the value bar");
      const collapsed = json(
        await page.evaluate(`JSON.stringify({
                path: document.querySelector('.jsonl-valuebar__path')?.innerText ?? null,
                expanded: document.querySelector('.jsonl-valuebar__toggle')?.getAttribute('aria-expanded'),
                body: !!document.querySelector('.jsonl-valuebar__scroll'),
                preview: document.querySelector('.jsonl-valuebar__preview')?.innerText.length ?? 0,
                treePreview: [...document.querySelectorAll('.jsonl-val')]
                    .map(node => node.textContent.length)
                    .sort((a, b) => b - a)[0] ?? 0,
            })`),
      );
      expect(collapsed.path === "longValue", `value bar path is ${collapsed.path}`);
      expect(collapsed.expanded === "false", "the value panel opened on selection");
      expect(!collapsed.body, "the value panel rendered its body while collapsed");
      // 120 characters plus the `… (5,000 chars)` marker.
      expect(collapsed.treePreview <= 160, `tree preview is ${collapsed.treePreview} chars`);

      // The keyboard path: Enter on the focused tree/pane toggles the panel.
      await page.evaluate(`(() => {
                const detail = document.querySelector('.jsonl-detail');
                detail.focus();
                detail.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            })()`);
      const expanded = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__scroll')`);
      expect(expanded, "Enter did not expand the value panel");
      const state = json(
        await page.evaluate(`JSON.stringify({
                chars: document.querySelector('.jsonl-valuebar__scroll')?.textContent.length ?? 0,
                tail: document.querySelector('.jsonl-valuebar__scroll')?.textContent.slice(-4) ?? null,
                count: document.querySelector('.jsonl-valuebar__count')?.innerText ?? null,
                toggleLabel: document.querySelector('.jsonl-valuebar__toggle')?.getAttribute('aria-label'),
                chunks: document.querySelectorAll('.jsonl-valuebar__chunk').length,
            })`),
      );
      expect(state.chars === 5000, `value panel shows ${state.chars} characters`);
      expect(state.tail === "oong", `value panel tail is ${state.tail}`);
      expect(/5,000 characters/.test(state.count ?? ""), `value count is ${state.count}`);
      expect(state.chunks >= 1, `the panel rendered ${state.chunks} chunks`);
      // The panel is the only full-text channel, so it needs a way out of the 200px strip.
      await page.evaluate(`document.querySelector('.jsonl-valuebar__expand')?.click()`);
      const widened = await page.waitFor(
        `!!document.querySelector('.jsonl-valuebar__body--expanded')`,
      );
      expect(widened, "the expand toggle did not widen the panel");
      await page.evaluate(`document.querySelector('.jsonl-valuebar__expand')?.click()`);
      // The button's accessible name is its action, not "path preview type count ...".
      expect(state.toggleLabel === "Collapse value", `value toggle label is ${state.toggleLabel}`);
      // Ctrl+C on the toggle (not only on the tree) copies the whole value.
      await page.evaluate(`(() => {
                window.__copied = [];
                Object.defineProperty(navigator, 'clipboard', {
                    configurable: true,
                    value: { writeText: async (text) => { window.__copied.push(text); } },
                });
                const toggle = document.querySelector('.jsonl-valuebar__toggle');
                toggle.focus();
                toggle.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
            })()`);
      await new Promise((resolve) => setTimeout(resolve, 80));
      const copied = await page.evaluate(`window.__copied?.[0]?.length ?? 0`);
      expect(copied === 5000, `Ctrl+C copied ${copied} characters, not 5,000`);
      // Escape closes the panel from inside its scroll area and must not strand focus on body.
      await page.evaluate(`(() => {
                const text = document.querySelector('.jsonl-valuebar__scroll');
                text.focus();
                text.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            })()`);
      const restored = await page.waitFor(
        `document.activeElement?.classList.contains('jsonl-valuebar__toggle') && !document.querySelector('.jsonl-valuebar__scroll')`,
      );
      expect(restored, "Escape did not close the panel and restore focus to its toggle");
      return `tree ${collapsed.treePreview} chars, panel 5,000 chars in ${state.chunks} chunks, Enter/Ctrl+C/Escape/expand work`;
    },
  },
  {
    name: "jsonl-value-panel-show-full-entry",
    async run({ page, base, press }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 14);
      await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find(node => node.innerText.startsWith('longValue'));
                row?.querySelector('.ant-tree-node-content-wrapper')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const bar = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__toggle')`);
      expect(bar, "selecting a string row did not show the value bar");
      const collapsed = json(
        await page.evaluate(`JSON.stringify((() => {
                const toggle = document.querySelector('.jsonl-valuebar__toggle');
                const label = toggle?.querySelector('.jsonl-valuebar__toggle-label');
                const rect = label?.getBoundingClientRect();
                return {
                    tag: toggle?.tagName ?? null,
                    ariaExpanded: toggle?.getAttribute('aria-expanded') ?? null,
                    ariaControls: toggle?.getAttribute('aria-controls') ?? null,
                    ariaLabel: toggle?.getAttribute('aria-label') ?? null,
                    label: label?.innerText ?? null,
                    labelVisible: !!rect && rect.width > 0 && rect.height > 0
                        && rect.left >= -1 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1,
                    expandButton: !!document.querySelector('.jsonl-valuebar__expand'),
                    body: !!document.querySelector('.jsonl-valuebar__body'),
                };
            })())`),
      );
      // Collapsed: the full-value entry is a visible text button, not just an 11px chevron.
      expect(
        collapsed.tag === "BUTTON" && collapsed.ariaExpanded === "false",
        `collapsed toggle is ${JSON.stringify(collapsed)}`,
      );
      expect(
        collapsed.ariaLabel === "Show full value" && collapsed.label === "Show full value",
        `visible/accessible collapsed names are ${JSON.stringify([collapsed.label, collapsed.ariaLabel])}`,
      );
      expect(collapsed.labelVisible, "the collapsed Show full value label is not visible");
      expect(
        !collapsed.body && !collapsed.expandButton,
        "the panel body or its Expand button rendered while collapsed",
      );
      expect(
        collapsed.ariaControls === null,
        `collapsed toggle still points aria-controls at ${collapsed.ariaControls}`,
      );

      // A real Tab traversal reaches the visible button in its collapsed state.
      await page.evaluate(`(() => {
                document.activeElement?.blur?.();
                document.body.focus?.();
            })()`);
      let focused = false;
      for (let step = 0; step < 25 && !focused; step++) {
        await press("Tab");
        focused = await page.evaluate(
          `document.activeElement?.classList.contains('jsonl-valuebar__toggle') === true`,
        );
      }
      expect(focused, "Tab never reached the visible Show full value button");

      // Clicking the visible label opens the same panel the whole-row hotspot opens.
      await page.evaluate(`document.querySelector('.jsonl-valuebar__toggle-label')?.click()`);
      const opened = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__body')`);
      expect(opened, "clicking the Show full value label did not open the panel");
      const expanded = json(
        await page.evaluate(`JSON.stringify((() => {
                const toggle = document.querySelector('.jsonl-valuebar__toggle');
                const label = toggle?.querySelector('.jsonl-valuebar__toggle-label');
                const controls = toggle?.getAttribute('aria-controls');
                const body = controls ? document.getElementById(controls) : null;
                const buttons = [...document.querySelectorAll('button')];
                const expand = document.querySelector('.jsonl-valuebar__expand');
                return {
                    ariaExpanded: toggle?.getAttribute('aria-expanded') ?? null,
                    controls: controls ?? null,
                    bodyClass: body?.className ?? null,
                    label: label?.innerText ?? null,
                    expandLabel: expand?.innerText ?? null,
                    expandCount: buttons.filter(b => b.innerText.trim() === 'Expand').length,
                    showCount: buttons.filter(b => b.innerText.trim() === 'Show full value'
                        || b.getAttribute('aria-label') === 'Show full value').length,
                };
            })())`),
      );
      expect(expanded.ariaExpanded === "true", "aria-expanded did not become true");
      expect(
        !!expanded.controls && (expanded.bodyClass ?? "").includes("jsonl-valuebar__body"),
        `aria-controls ${expanded.controls} does not resolve to the value body (${expanded.bodyClass})`,
      );
      expect(expanded.label === "Collapse value", `expanded toggle text is ${expanded.label}`);
      // No duplicate, conflicting entry points once the panel is open: the row says Collapse
      // value and only the one Expand (height) button remains.
      expect(
        expanded.expandCount === 1 && expanded.expandLabel === "Expand",
        `expanded panel has ${expanded.expandCount} Expand buttons (${expanded.expandLabel})`,
      );
      expect(expanded.showCount === 0, "the expanded panel still advertises Show full value");
      return "collapsed Show full value label is visible, Tab-reachable and opens the panel; aria-controls resolves; no duplicate action when open";
    },
  },
  {
    name: "jsonl-expand-all-confirm-theme",
    async run({ page, base }) {
      await openJsonl(page, base, "dark", "&wide=60");
      await jumpJsonl(page, 1);
      const ready = await page.waitFor(
        `!!document.querySelector('.jsonl-detail__tree') && [...document.querySelectorAll('.jsonl-bottombar .ant-btn')].some(b => b.innerText.trim() === 'Collapse all')`,
      );
      expect(ready, "the wide entry did not render its actions");
      await page.evaluate(
        `[...document.querySelectorAll('.jsonl-bottombar .ant-btn')].find(b => b.innerText.trim() === 'Collapse all')?.click()`,
      );
      const collapsed = await page.waitFor(
        `document.querySelectorAll('.jsonl-detail__tree .ant-tree-switcher_open').length === 0`,
      );
      expect(collapsed, "Collapse all left nodes open");
      await page.evaluate(
        `[...document.querySelectorAll('.jsonl-bottombar .ant-btn')].find(b => b.innerText.trim() === 'Expand all')?.click()`,
      );
      const shown = await page.waitFor(`!!document.querySelector('.ant-modal-confirm')`);
      expect(shown, "Expand all on a 6,060-node entry did not ask for confirmation");
      const modal = json(
        await page.evaluate(`JSON.stringify({
                title: (document.querySelector('.ant-modal-confirm-title') ?? document.querySelector('.ant-modal-title'))?.innerText ?? null,
                body: document.querySelector('.ant-modal-confirm-content')?.innerText ?? null,
                buttons: [...document.querySelectorAll('.ant-modal-confirm-btns button')].map(b => b.innerText.trim()),
                background: getComputedStyle(document.querySelector('.ant-modal-confirm .ant-modal-container')).backgroundColor,
            })`),
      );
      expect(
        modal.title === "Expand every node?",
        `confirm title is ${JSON.stringify(modal.title)}`,
      );
      expect(
        (modal.body ?? "").includes("6060 nodes"),
        `confirm body is ${JSON.stringify(modal.body)}`,
      );
      expect(
        modal.buttons.includes("Cancel") && modal.buttons.includes("Expand all"),
        `confirm buttons are ${JSON.stringify(modal.buttons)}`,
      );
      // A static Modal.confirm renders outside ConfigProvider and paints the default light
      // surface. Inside it, the dark viewer's elevated token (#202020) applies.
      expect(
        modal.background === "rgb(32, 32, 32)",
        `confirm dialog surface is ${modal.background}, not the dark viewer's themed rgb(32, 32, 32)`,
      );
      // Cancel closes without changing the expansion.
      await page.evaluate(
        `[...document.querySelectorAll('.ant-modal-confirm-btns button')].find(b => b.innerText.trim() === 'Cancel')?.click()`,
      );
      const closed = await page.waitFor(`!document.querySelector('.ant-modal-confirm')`);
      expect(closed, "Cancel did not close the confirmation");
      await page.sleep(120);
      const afterCancel = await page.evaluate(
        `document.querySelectorAll('.jsonl-detail__tree .ant-tree-switcher_open').length`,
      );
      expect(afterCancel === 0, `Cancel still expanded ${afterCancel} nodes`);
      // OK applies the expansion.
      await page.evaluate(
        `[...document.querySelectorAll('.jsonl-bottombar .ant-btn')].find(b => b.innerText.trim() === 'Expand all')?.click()`,
      );
      const again = await page.waitFor(`!!document.querySelector('.ant-modal-confirm')`);
      expect(again, "the confirmation did not reappear for the confirm path");
      await page.evaluate(
        `[...document.querySelectorAll('.ant-modal-confirm-btns button')].find(b => b.innerText.trim() === 'Expand all')?.click()`,
      );
      const expanded = await page.waitFor(
        `!document.querySelector('.ant-modal-confirm') && document.querySelectorAll('.jsonl-detail__tree .ant-tree-switcher_open').length > 0`,
      );
      expect(expanded, "confirming Expand all did not expand the tree");
      return `6,060-node confirm dialog themed ${modal.background}; Cancel leaves the tree collapsed, OK expands it`;
    },
  },
  {
    name: "jsonl-bottom-actions-wrap-narrow-german",
    async run({ page, base, setViewport }) {
      await setViewport(700, 700);
      await openJsonl(page, base, "dark", "&lang=de");
      // The jump helper looks for the English "Go" label, so open entry 1 from the directory.
      await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-index__tree .ant-tree-treenode')]
                    .find(node => node.querySelector('.jsonl-lineno')?.innerText.trim() === '1');
                row?.querySelector('.ant-tree-node-content-wrapper')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const loaded = await page.waitFor(
        `document.querySelector('.jsonl-detail__index')?.innerText.trim() === 'L1' && !!document.querySelector('.jsonl-detail__tree')`,
      );
      expect(loaded, "the German viewer never opened entry 1");
      const ready = await page.waitFor(
        `!!document.querySelector('.jsonl-bottombar .jsonl-detail__header')`,
      );
      expect(ready, "bottom actions are missing");
      // Select a scalar leaf so the collapsed value panel has to fit the narrow pane too.
      await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find(node => node.innerText.trim().startsWith('name'));
                row?.querySelector('.ant-tree-node-content-wrapper')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const barShown = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__toggle')`);
      expect(barShown, "selecting a field did not render the value panel");
      const readLayout = `JSON.stringify((() => {
                const header = document.querySelector('.jsonl-bottombar .jsonl-detail__header');
                const bar = document.querySelector('.jsonl-bottombar');
                const headerRect = header.getBoundingClientRect();
                const rects = [...document.querySelectorAll('.jsonl-bottombar .ant-btn, .jsonl-bottombar .ant-segmented-item')].map(control => {
                    const rect = control.getBoundingClientRect();
                    return {
                        text: control.innerText.trim(),
                        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
                        scrollWidth: control.scrollWidth, clientWidth: control.clientWidth,
                        scrollHeight: control.scrollHeight, clientHeight: control.clientHeight,
                    };
                });
                const toggle = document.querySelector('.jsonl-valuebar__toggle');
                const label = document.querySelector('.jsonl-valuebar__toggle-label');
                const labelRect = label?.getBoundingClientRect();
                const toggleRect = toggle?.getBoundingClientRect();
                return {
                    labels: rects.map(r => r.text),
                    offscreen: rects.filter(r => r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1),
                    escaped: rects.filter(r => r.top < headerRect.top - 1 || r.bottom > headerRect.bottom + 1),
                    clipped: rects.filter(r => r.scrollWidth > r.clientWidth + 1 || r.scrollHeight > r.clientHeight + 1),
                    rows: new Set(rects.map(r => Math.round((r.top + r.bottom) / 2))).size,
                    headerHeight: headerRect.height,
                    headerOverflow: header.scrollWidth - header.clientWidth,
                    barOverflow: bar.scrollWidth - bar.clientWidth,
                    barHeight: bar.getBoundingClientRect().height,
                    valueLabel: label?.innerText ?? null,
                    valueLabelVisible: !!labelRect && labelRect.width > 0 && labelRect.height > 0
                        && labelRect.left >= -1 && labelRect.right <= innerWidth + 1,
                    valueRowFits: !!toggleRect && toggleRect.right <= innerWidth + 1
                        && toggle.scrollWidth <= toggle.clientWidth + 1,
                };
            })())`;
      const layouts = {};
      for (const width of [700, 480]) {
        await setViewport(width, 700);
        await page.sleep(160);
        const state = json(await page.evaluate(readLayout));
        layouts[width] = state;
        for (const required of [
          "Alle aufklappen",
          "Alle einklappen",
          "Wert kopieren",
          "Pfad kopieren",
          "Baum",
          "Roh",
        ]) {
          expect(
            state.labels.includes(required),
            `missing core action ${required} at ${width}px: ${JSON.stringify(state.labels)}`,
          );
        }
        expect(
          state.offscreen.length === 0,
          `actions outside the ${width}px window: ${JSON.stringify(state.offscreen)}`,
        );
        expect(
          state.clipped.length === 0,
          `actions with clipped text at ${width}px: ${JSON.stringify(state.clipped)}`,
        );
        expect(
          state.escaped.length === 0,
          `actions escaped the header box at ${width}px: ${JSON.stringify(state.escaped)}`,
        );
        expect(
          state.headerOverflow <= 1 && state.barOverflow <= 1,
          `overflow at ${width}px: header=${state.headerOverflow} bar=${state.barOverflow}`,
        );
        expect(state.barHeight >= 44, `bottom bar height at ${width}px is ${state.barHeight}`);
        expect(
          state.valueLabel === "Vollständigen Wert anzeigen",
          `collapsed value label at ${width}px is ${JSON.stringify(state.valueLabel)}`,
        );
        expect(state.valueLabelVisible, `the visible full-value label is cut off at ${width}px`);
        expect(state.valueRowFits, `the collapsed value row overflows at ${width}px`);
      }
      const narrow = layouts[480];
      expect(
        narrow.rows >= 2 && narrow.headerHeight > 40,
        `German actions did not wrap at 480px (${narrow.rows} rows, header ${narrow.headerHeight}px)`,
      );
      return `German core actions: ${layouts[700].rows} row at 700px, ${narrow.rows} rows (header ${narrow.headerHeight}px) at 480px; "${narrow.valueLabel}" stays visible`;
    },
  },
  {
    name: "jsonl-long-tree-reaches-its-last-row",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 14);
      const reached = await page.evaluate(`(async () => {
                const holder = document.querySelector('.jsonl-detail__tree .ant-tree-list-holder');
                if (!holder) return JSON.stringify({ missing: true });
                holder.scrollTop = holder.scrollHeight;
                await new Promise(resolve => setTimeout(resolve, 250));
                holder.scrollTop = holder.scrollHeight;
                await new Promise(resolve => setTimeout(resolve, 250));
                const more = document.querySelector('.jsonl-detail__tree .jsonl-more');
                const holderRect = holder.getBoundingClientRect();
                const rect = more?.getBoundingClientRect();
                return JSON.stringify({
                    scrollTop: Math.round(holder.scrollTop),
                    max: holder.scrollHeight - holder.clientHeight,
                    text: more?.innerText ?? null,
                    visible: !!rect && rect.top >= holderRect.top - 1 && rect.bottom <= holderRect.bottom + 1,
                });
            })()`);
      const state = json(reached);
      expect(!state.missing, "the virtual tree has no scroll holder");
      expect(/2301 more keys/.test(state.text ?? ""), `overflow row is ${state.text}`);
      expect(
        state.visible,
        `overflow row is outside the viewport (${state.scrollTop}/${state.max})`,
      );
      return `2,500-key entry: last row "${state.text}" reached at ${state.scrollTop}/${state.max}px`;
    },
  },
  {
    name: "jsonl-many-rows-reach-the-last-entry",
    async run({ page, base }) {
      await openJsonl(page, base, "dark", "&many=300");
      const reached = await page.evaluate(`(async () => {
                const holder = document.querySelector('.jsonl-index__tree .ant-tree-list-holder');
                if (!holder) return JSON.stringify({ missing: true });
                holder.scrollTop = holder.scrollHeight;
                await new Promise(resolve => setTimeout(resolve, 250));
                holder.scrollTop = holder.scrollHeight;
                await new Promise(resolve => setTimeout(resolve, 250));
                const rows = [...document.querySelectorAll('.jsonl-index__tree .ant-tree-treenode')];
                const holderRect = holder.getBoundingClientRect();
                const last = rows[rows.length - 1];
                const rect = last?.getBoundingClientRect();
                return JSON.stringify({
                    scrollTop: Math.round(holder.scrollTop),
                    max: holder.scrollHeight - holder.clientHeight,
                    lastLine: last?.querySelector('.jsonl-lineno')?.innerText ?? null,
                    visible: !!rect && rect.top >= holderRect.top - 1 && rect.bottom <= holderRect.bottom + 1,
                });
            })()`);
      const state = json(reached);
      expect(!state.missing, "the directory has no scroll holder");
      expect(state.lastLine === "300", `last rendered entry is ${state.lastLine}`);
      expect(state.visible, `entry 300 is outside the viewport (${state.scrollTop}/${state.max})`);
      return `entry 300 reached at ${state.scrollTop}/${state.max}px`;
    },
  },
  {
    name: "jsonl-search-then-jump-recenters",
    async run({ page, base }) {
      // The old fixture (14 rows) could not expose the bug: its initial window already held
      // the target. With 1000 rows the initial window is [1, 500), so row 900 only appears if
      // clearing search actually recentred the directory.
      await openJsonl(page, base, "dark", "&many=1000");
      await page.evaluate(`(() => {
                const input = document.querySelector('.jsonl-search input');
                const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
                input.focus();
                setter.call(input, 'id');
                input.dispatchEvent(new Event('input', { bubbles: true }));
            })()`);
      const matched = await page.waitFor(`(() => {
                const text = document.querySelector('.jsonl-search-status')?.innerText ?? '';
                return /\\d+ match/.test(text) && !text.includes('Searching');
            })()`);
      expect(matched, "search did not settle before the jump");
      await jumpJsonl(page, 900);
      const recentred = await page.waitFor(
        `document.querySelector('.jsonl-index__tree .ant-tree-treenode-selected .jsonl-lineno')?.innerText === '900'`,
      );
      expect(recentred, "the directory did not recentre on the jumped-to entry");
      const state = json(
        await page.evaluate(`JSON.stringify({
                status: document.querySelector('.jsonl-search-status')?.innerText ?? null,
                selected: document.querySelector('.jsonl-index__tree .ant-tree-treenode-selected .jsonl-lineno')?.innerText ?? null,
                query: document.querySelector('.jsonl-search input')?.value ?? null,
            })`),
      );
      expect(state.status === null, `search status survived the jump: ${state.status}`);
      expect(state.query === "", `search field still holds ${state.query}`);
      expect(state.selected === "900", `directory recentred on ${state.selected}, not 900`);
      return "search cleared, directory recentred on L900";
    },
  },
  {
    name: "jsonl-truncation-is-visible",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 11);
      const tree = json(
        await page.evaluate(`JSON.stringify({
                warning: document.querySelector('.jsonl-detail__error .jsonl-chip--warn')?.innerText ?? null,
                hint: [...document.querySelectorAll('.jsonl-detail__error .jsonl-detail__notice')].map(n => n.innerText).join(' '),
                body: document.querySelector('.jsonl-detail__error .jsonl-detail__raw')?.innerText.length ?? 0,
            })`),
      );
      expect(/too large/i.test(tree.warning ?? ""), `too-large chip is ${tree.warning}`);
      expect(/8\.0 MB/.test(tree.hint), `missing parse limit: ${tree.hint}`);
      expect(
        /Showing the first 120 characters — the full text is in the value panel/.test(tree.hint),
        `missing summary notice: ${tree.hint}`,
      );
      expect(tree.body === 120, `the error body is ${tree.body} chars, not the 120 summary`);
      // The raw view carries a counted notice; a silent cut was the bug.
      await page.evaluate(`[...document.querySelectorAll('.ant-segmented-item')]
                .find(node => node.innerText.trim() === 'Raw')
                ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
      const notice = await page.waitFor(
        `!!document.querySelector('.jsonl-detail__rawpane .jsonl-detail__notice')`,
      );
      expect(notice, "raw view hid the fact that its text is truncated");
      const raw = json(
        await page.evaluate(`JSON.stringify({
                text: document.querySelector('.jsonl-detail__rawpane .jsonl-detail__raw')?.innerText.length ?? 0,
                notice: document.querySelector('.jsonl-detail__rawpane .jsonl-detail__notice')?.innerText ?? null,
            })`),
      );
      expect(raw.text === 120, `raw view shipped ${raw.text} characters`);
      expect(/of 9,437,184 characters/.test(raw.notice ?? ""), `raw notice is ${raw.notice}`);
      return "8 MB hint + 120-char summary + counted notice in tree and raw";
    },
  },
  {
    name: "jsonl-short-window-load-more",
    async run({ page, base }) {
      // A byte-budgeted host can return one row per request. If that window never overflows
      // the pane there is no scrollbar and no scroll event, so the directory must fill itself
      // and leave a row that can request the next chunk.
      await openJsonl(page, base, "dark", "&many=300&limit=1");
      const loaded = await page.waitFor(
        `Number(document.querySelector('.jsonl-index')?.dataset.loaded ?? 0) >= 4`,
      );
      expect(loaded, "a short window never auto-filled");
      const button = await page.waitFor(`!!document.querySelector('.jsonl-load-more')`);
      expect(button, "a short window has no load-more row");
      const before = Number(
        await page.evaluate(`document.querySelector('.jsonl-index')?.dataset.loaded ?? 0`),
      );
      const visible = await page.evaluate(`(() => {
                const holder = document.querySelector('.jsonl-index__tree .ant-tree-list-holder');
                const more = document.querySelector('.jsonl-load-more');
                if (!holder || !more) return false;
                const h = holder.getBoundingClientRect();
                const r = more.getBoundingClientRect();
                return r.top >= h.top - 1 && r.bottom <= h.bottom + 1;
            })()`);
      expect(visible, "the load-more row is outside the pane");
      await page.evaluate(`document.querySelector('.jsonl-load-more')?.click()`);
      const grew = await page.waitFor(
        `Number(document.querySelector('.jsonl-index')?.dataset.loaded ?? 0) > ${before}`,
      );
      expect(grew, "the load-more row did not append another chunk");
      return `${before} rows auto-filled from 1-row chunks; load-more appends`;
    },
  },
  {
    name: "jsonl-scalar-root-panel",
    async run({ page, base }) {
      // A line whose value is one long string has no tree row to select; the panel is still
      // the only way to read it past the 120-character preview.
      await openJsonl(page, base);
      await jumpJsonl(page, 15);
      const bar = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__toggle')`);
      expect(bar, "a scalar root got no value panel");
      const state = json(
        await page.evaluate(`JSON.stringify({
                treeRows: document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode').length,
                path: document.querySelector('.jsonl-valuebar__path')?.innerText ?? null,
                expanded: document.querySelector('.jsonl-valuebar__toggle')?.getAttribute('aria-expanded'),
            })`),
      );
      expect(state.treeRows === 0, `scalar root rendered ${state.treeRows} tree rows`);
      expect(state.path === "L15", `scalar root path is ${state.path}`);
      expect(state.expanded === "false", "the scalar panel opened on selection");
      await page.evaluate(`(() => {
                const detail = document.querySelector('.jsonl-detail');
                detail.focus();
                detail.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            })()`);
      const opened = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__scroll')`);
      expect(opened, "Enter did not expand the scalar value");
      const chars = await page.evaluate(
        `document.querySelector('.jsonl-valuebar__scroll')?.textContent.length ?? 0`,
      );
      expect(chars === 312, `scalar panel shows ${chars} characters`);
      return "scalar root: panel opens without a tree row, 312 chars";
    },
  },
  {
    name: "jsonl-raw-summary",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 13);
      const ready = await page.waitFor(
        `document.querySelector('.jsonl-detail__index')?.innerText === 'L13' && !!document.querySelector('.jsonl-detail__tree')`,
      );
      expect(ready, "entry 13 never rendered");
      await page.evaluate(`[...document.querySelectorAll('.ant-segmented-item')]
                .find(node => node.innerText.trim() === 'Raw')
                ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`);
      const painted = await page.waitFor(
        `!!document.querySelector('.jsonl-detail__rawpane .jsonl-detail__raw')`,
      );
      expect(painted, "Raw did not render its summary");
      const state = json(
        await page.evaluate(`JSON.stringify({
                body: document.querySelector('.jsonl-detail__rawpane .jsonl-detail__raw')?.innerText.length ?? 0,
                notice: document.querySelector('.jsonl-detail__rawpane .jsonl-detail__notice')?.innerText ?? null,
                bar: !!document.querySelector('.jsonl-valuebar__toggle'),
            })`),
      );
      // Raw is a summary too (ADR-0030): the host ships the value, not the line.
      expect(state.body <= 121, `Raw painted ${state.body} characters, not the 120 summary`);
      expect(/of [\d,]+ characters/.test(state.notice ?? ""), `raw notice is ${state.notice}`);
      expect(state.bar, "the value bar is missing; the panel is the full-text channel");
      return `raw summary ${state.body} chars + counted notice`;
    },
  },
  {
    name: "jsonl-expand-lazy-array",
    async run({ page, base }) {
      await openJsonl(page, base, "dark", "&nested=1");
      const ready = await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`);
      expect(ready, "the nested transcript never rendered");
      const before = json(
        await page.evaluate(`JSON.stringify({
                    keys: [...document.querySelectorAll('.jsonl-detail__tree .jsonl-key')]
                        .map(node => node.textContent.trim()),
                    contentSwitcher: ([...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                        .find(node => node.querySelector('.jsonl-key')?.textContent?.trim() === 'content')
                        ?.querySelector('.ant-tree-switcher')?.className) ?? null,
                })`),
      );
      // The record is small enough to auto-expand every key, so a depth-3 array must have its
      // children rendered — an expanded arrow over an empty subtree is the bug. `[0]`/`[1]`
      // appear twice: once under `messages`, once under `content`.
      const zeros = before.keys.filter((key) => key === "[0]").length;
      const ones = before.keys.filter((key) => key === "[1]").length;
      expect(
        zeros >= 2 && ones >= 2,
        `the expanded content array rendered no children: ${before.keys.join(", ")}`,
      );
      expect(
        (before.contentSwitcher ?? "").includes("switcher_open"),
        `content did not start expanded: ${before.contentSwitcher}`,
      );
      // Expand one child object; the second lazy level must load through the same path.
      const clicked = await page.evaluate(`(() => {
                const rows = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')];
                const contentAt = rows.findIndex(node =>
                    node.querySelector('.jsonl-key')?.textContent?.trim() === 'content');
                const row = rows.slice(contentAt + 1).find(node =>
                    node.querySelector('.jsonl-key')?.textContent?.trim() === '[0]'
                        && node.querySelector('.ant-tree-switcher_close'));
                row?.querySelector('.ant-tree-switcher_close')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return !!row;
            })()`);
      expect(clicked, "content[0] was not rendered as a collapsed child");
      const fields = await page.waitFor(
        `[...document.querySelectorAll('.jsonl-detail__tree .jsonl-key')]
                    .some(node => node.textContent.trim() === 'image_url')`,
      );
      expect(fields, "expanding content[0] rendered no fields");
      const toggled = await page.evaluate(`(async () => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find(node => node.querySelector('.jsonl-key')?.textContent?.trim() === 'content');
                row?.querySelector('.ant-tree-switcher')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                await new Promise(resolve => setTimeout(resolve, 120));
                row?.querySelector('.ant-tree-switcher')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return true;
            })()`);
      expect(toggled, "content could not be collapsed and expanded again");
      const again = await page.waitFor(
        `[...document.querySelectorAll('.jsonl-detail__tree .jsonl-key')]
                    .filter(node => node.textContent.trim() === '[0]').length >= 2`,
      );
      expect(again, "re-expanding content did not restore its children");
      return `expanded content shows its two children; content[0] exposes image_url`;
    },
  },
  {
    name: "jsonl-expand-lazy-node",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 16);
      const ready = await page.waitFor(
        `document.querySelector('.jsonl-detail__index')?.innerText === 'L16' && !!document.querySelector('.jsonl-detail__tree')`,
      );
      expect(ready, "the dense entry never rendered");
      const clicked = await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find(node => node.querySelector('.jsonl-key')?.textContent?.trim() === 'parameters'
                        && node.querySelector('.ant-tree-switcher_close'));
                const switcher = row?.querySelector('.ant-tree-switcher_close');
                switcher?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return !!switcher;
            })()`);
      expect(clicked, "no collapsed lazy node named parameters was rendered");
      const loaded = await page.waitFor(
        `[...document.querySelectorAll('.jsonl-detail__tree .jsonl-key')]
                    .some(node => node.textContent.trim() === 'properties')`,
      );
      expect(loaded, "the clicked lazy node rendered no children");
      return "a clicked lazy node loads its children";
    },
  },
  {
    name: "jsonl-expansion-invariants",
    async run({ page, base }) {
      const probe = `(() => {
                const rows = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')];
                const read = (row) => ({
                    level: row.querySelectorAll('.ant-tree-indent-unit').length + 1,
                    key: row.querySelector('.jsonl-key')?.textContent?.trim() ?? '?',
                    open: !!row.querySelector('.ant-tree-switcher_open'),
                    loading: !!row.querySelector('.ant-tree-switcher-loading-icon'),
                    switcher: row.querySelector('.ant-tree-switcher')?.className ?? '',
                    type: row.querySelector('.jsonl-type')?.textContent ?? '',
                });
                const info = rows.map(read);
                const violations = [];
                for (let i = 0; i < info.length - 1; i++) {
                    const node = info[i];
                    if (!node.open || node.loading) continue;
                    if (info[i + 1].level <= node.level) violations.push(node.key + '@' + node.level);
                }
                // Under a screenful there is no virtual-list cut, so even the last row must not
                // be an open branch that ends the list.
                const last = info[info.length - 1];
                if (info.length < 20 && last && last.open && !last.loading &&
                    !/array\\[0\\]|object\\{0\\}/.test(last.type)) {
                    violations.push(last.key + '@' + last.level + ':last');
                }
                return JSON.stringify({
                    rows: info.length,
                    keys: info.map((node) => node.key),
                    violations,
                    emptyOpen: info.filter((node) =>
                        node.open && /array\\[0\\]|object\\{0\\}/.test(node.type)).length,
                    emptySwitchers: info.filter((node) =>
                        /^(emptyArray|emptyObject)$/.test(node.key) && !node.switcher.includes('noop')).length,
                });
            })()`;
      const reports = [];
      await openJsonl(page, base, "dark", "&edge=1");
      for (let index = 0; index < 3; index++) {
        if (index > 0) await jumpJsonl(page, index + 1);
        const ready = await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`);
        expect(ready, `edge entry ${index} never rendered`);
        await page.sleep(900);
        const report = json(await page.evaluate(probe));
        expect(
          report.violations.length === 0,
          `edge entry ${index}: open rows with no child rows: ${JSON.stringify(report.violations)} (keys: ${report.keys.join(", ")})`,
        );
        expect(
          report.emptyOpen === 0,
          `edge entry ${index}: empty composites offered an expand arrow (${report.emptyOpen})`,
        );
        if (index === 1) {
          expect(report.emptySwitchers === 0, "empty composites still rendered an expand switcher");
        }
        reports.push(`edge-${index}: ${report.rows} rows [${report.keys.join(", ")}]`);
      }
      // Same invariant on the everyday fixtures, not only the synthetic edge shapes.
      await openJsonl(page, base);
      const dense = await page.waitFor(
        `document.querySelector('.jsonl-detail__index')?.innerText === 'L1' && !!document.querySelector('.jsonl-detail__tree')`,
      );
      expect(dense, "the default fixture never rendered");
      await page.sleep(700);
      const everyday = json(await page.evaluate(probe));
      expect(
        everyday.violations.length === 0,
        `default entry: open rows with no child rows: ${JSON.stringify(everyday.violations)}`,
      );
      await jumpJsonl(page, 16);
      await page.waitFor(`document.querySelector('.jsonl-detail__index')?.innerText === 'L16'`);
      await page.sleep(900);
      const heavy = json(await page.evaluate(probe));
      expect(
        heavy.violations.length === 0,
        `dense entry: open rows with no child rows: ${JSON.stringify(heavy.violations)} (keys: ${heavy.keys.join(", ")})`,
      );
      reports.push(`default: ${everyday.rows} rows`, `dense: ${heavy.rows} rows`);

      // The 200-child cap: the overflow row has to exist and stay a leaf.
      await openJsonl(page, base, "dark", "&edge=1");
      await page.evaluate(`(async () => {
                const holder = document.querySelector('.jsonl-detail__tree .ant-tree-list-holder');
                if (!holder) return;
                for (let i = 0; i < 6; i++) {
                    holder.scrollTop = holder.scrollHeight;
                    await new Promise((resolve) => setTimeout(resolve, 150));
                }
            })()`);
      const more = await page.evaluate(
        `document.querySelector('.jsonl-detail__tree .jsonl-more')?.innerText ?? null`,
      );
      expect(/60 more keys/.test(more ?? ""), `wide array overflow row is ${more}`);

      // A fourth-level lazy node loads like the others when clicked.
      await jumpJsonl(page, 3);
      await page.waitFor(`document.querySelector('.jsonl-detail__index')?.innerText === 'L3'`);
      const deepClick = await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find((node) => node.querySelector('.jsonl-key')?.textContent?.trim() === 'l3'
                        && node.querySelector('.ant-tree-switcher_close'));
                row?.querySelector('.ant-tree-switcher_close')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return !!row;
            })()`);
      expect(deepClick, "the fourth-level lazy row was not collapsed");
      const bottom = await page.waitFor(
        `[...document.querySelectorAll('.jsonl-detail__tree .jsonl-key')]
                    .some((node) => node.textContent.trim() === 'l4')`,
      );
      expect(bottom, "the fourth-level lazy node rendered no child");
      reports.push("wide overflow + fourth-level lazy node ok");
      return reports.join(" · ");
    },
  },
  {
    name: "jsonl-search-marks-loaded-lazy-values",
    async run({ page, base }) {
      await openJsonl(page, base, "dark", "&edge=1");
      await jumpJsonl(page, 4);
      const ready = await page.waitFor(
        `document.querySelector('.jsonl-detail__index')?.innerText === 'L4' && !!document.querySelector('.jsonl-detail__tree')`,
      );
      expect(ready, "the long-string entry never rendered");
      // deep (depth 3) is lazy; its child long arrives before there is any search term.
      const loaded = await page.waitFor(
        `[...document.querySelectorAll('.jsonl-detail__tree .jsonl-key')]
                    .some((node) => node.textContent.trim() === 'long')`,
      );
      expect(loaded, "the lazy node never loaded its long-string child");
      const before = await page.evaluate(
        `document.querySelector('.jsonl-detail__tree')?.innerText.includes('needle-marker') ?? false`,
      );
      expect(!before, "the 120-character summary unexpectedly includes the tail marker");
      await page.evaluate(setInput(".jsonl-search input", "needle-marker"));
      const marked = await page.waitFor(
        `[...document.querySelectorAll('.jsonl-detail__tree mark.jsonl-hit')]
                    .some((mark) => (mark.textContent ?? '').includes('needle-marker'))`,
      );
      expect(marked, "searching a value inside an already-loaded lazy node rendered no hit");
      return "a value loaded before the search is re-marked and re-centred";
    },
  },
  {
    name: "jsonl-select-loaded-child",
    async run({ page, base }) {
      await openJsonl(page, base, "dark", "&nested=1");
      await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`);
      // content[1] is a lazy child object; open it so its `text` leaf is selectable.
      const opened = await page.evaluate(`(() => {
                const rows = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')];
                const contentAt = rows.findIndex((node) =>
                    node.querySelector('.jsonl-key')?.textContent?.trim() === 'content');
                const row = rows.slice(contentAt + 1).find((node) =>
                    node.querySelector('.jsonl-key')?.textContent?.trim() === '[1]'
                        && node.querySelector('.ant-tree-switcher_close'));
                row?.querySelector('.ant-tree-switcher_close')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return !!row;
            })()`);
      expect(opened, "content[1] was not rendered as a collapsed child");
      const textRow = await page.waitFor(
        `!![...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find((node) => node.querySelector('.jsonl-key')?.textContent?.trim() === 'text')`,
      );
      expect(textRow, "content[1] never loaded its text leaf");
      const selected = await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find((node) => node.querySelector('.jsonl-key')?.textContent?.trim() === 'text');
                row?.querySelector('.ant-tree-node-content-wrapper')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                return !!row;
            })()`);
      expect(selected, "the text leaf under content[1] was not selectable");
      const bar = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__toggle')`);
      expect(bar, "selecting the loaded leaf did not open the value bar");
      const collapsed = json(
        await page.evaluate(`JSON.stringify({
                    path: document.querySelector('.jsonl-valuebar__path')?.innerText ?? null,
                    preview: document.querySelector('.jsonl-valuebar__preview')?.innerText ?? null,
                    count: document.querySelector('.jsonl-valuebar__count')?.innerText ?? null,
                })`),
      );
      expect(
        /Which object is closer/.test(collapsed.preview ?? ""),
        `the loaded leaf's value is not in the bar: ${JSON.stringify(collapsed)}`,
      );
      expect(
        /string/.test(collapsed.count ?? "") && !/undefined/.test(collapsed.count ?? ""),
        `the bar calls the value undefined: ${JSON.stringify(collapsed)}`,
      );
      await page.evaluate(
        `document.querySelector('.jsonl-valuebar__toggle')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      // The body is built on open; wait for the text, not just the container, or a slow CI
      // paint reads an empty scroll area.
      const openedPanel = await page.waitFor(
        `(document.querySelector('.jsonl-valuebar__scroll')?.innerText ?? '').includes('closer to the camera')`,
      );
      expect(openedPanel, "the value panel did not render the full value");
      const panel = json(
        await page.evaluate(`JSON.stringify({
                    body: document.querySelector('.jsonl-valuebar__scroll')?.innerText ?? null,
                    meta: document.querySelector('.jsonl-valuebar__meta')?.innerText ?? null,
                })`),
      );
      expect(
        /closer to the camera/.test(panel.body ?? ""),
        `the panel did not render the full value: ${JSON.stringify(panel)}`,
      );
      expect(!/undefined/.test(panel.meta ?? ""), `the panel meta is undefined: ${panel.meta}`);
      return `loaded leaf selected with its value (${collapsed.count})`;
    },
  },
  {
    name: "jsonl-frames-select",
    async run({ page, base }) {
      await openJsonl(page, base, "dark", "&many=300");
      const ready = await page.waitFor(
        `document.querySelectorAll('.jsonl-index__tree .ant-tree-treenode').length >= 20`,
      );
      expect(ready, "the directory rendered fewer than 20 rows");
      await page.clearFrames();
      const switches = await page.evaluate(`(async () => {
                const rows = [...document.querySelectorAll('.jsonl-index__tree .ant-tree-treenode')];
                const targets = rows.slice(0, 20);
                for (const row of targets) {
                    row.querySelector('.ant-tree-node-content-wrapper')
                        ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                    await new Promise((resolve) => setTimeout(resolve, 60));
                }
                return targets.length;
            })()`);
      expect(switches === 20, `only ${switches} directory rows were clicked`);
      return describeFrames(
        summarizeFrames(await framesOf(page), "20 entry switches"),
        "Entry switches rebuild the detail tree and stringify the selected value; check the lazy depth and the detail payload.",
      );
    },
  },
  {
    name: "jsonl-frames-expand",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 16);
      const ready = await page.waitFor(
        `document.querySelector('.jsonl-detail__index')?.innerText === 'L16' && !!document.querySelector('.jsonl-detail__tree')`,
      );
      expect(ready, "the dense entry never rendered");
      await page.clearFrames();
      const expanded = await page.evaluate(`(async () => {
                const switchers = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-switcher_close')];
                const targets = switchers.slice(0, 3);
                for (const switcher of targets) {
                    switcher.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                    await new Promise((resolve) => setTimeout(resolve, 150));
                }
                return targets.length;
            })()`);
      expect(expanded > 0, "the dense entry rendered no collapsed subtree");
      return describeFrames(
        summarizeFrames(await framesOf(page), `expand ${expanded} subtree(s)`),
        "Expanding builds the sub-model and loads children; check lazyDepth and the child count budget.",
      );
    },
  },
  {
    name: "jsonl-frames-panel",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 14);
      await page.evaluate(`(() => {
                const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
                    .find(node => node.innerText.startsWith('longValue'));
                row?.querySelector('.ant-tree-node-content-wrapper')
                    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            })()`);
      const bar = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__toggle')`);
      expect(bar, "selecting a long string did not open the value bar");
      await page.clearFrames();
      await page.evaluate(`(() => {
                const detail = document.querySelector('.jsonl-detail');
                detail.focus();
                detail.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            })()`);
      const opened = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__scroll')`);
      expect(opened, "the value panel did not open");
      await page.sleep(120);
      return describeFrames(
        summarizeFrames(await framesOf(page), "value panel open (5,000 chars)"),
        "Opening the panel stringifies the value and lays out its chunks; check jsonTextBounded and chunkText.",
      );
    },
  },
  {
    name: "jsonl-markdown-value",
    async run({ page, base }) {
      await openJsonl(page, base, "dark", "&markdown=1");
      await jumpJsonl(page, 18);
      await page.evaluate(`(() => {
        const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
          .find((node) => node.innerText.startsWith('readme'));
        row?.querySelector('.ant-tree-node-content-wrapper')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      const bar = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__toggle')`);
      expect(bar, "selecting the Markdown value did not show the value bar");
      await page.evaluate(`document.querySelector('.jsonl-valuebar__toggle')?.click()`);
      const rendered = await page.waitFor(
        `!!document.querySelector('.jsonl-valuebar__markdown-body h1')`,
      );
      expect(rendered, "the JSONL value panel did not render Markdown");
      const state = json(
        await page.evaluate(`JSON.stringify((() => {
          const body = document.querySelector('.jsonl-valuebar__markdown-body');
          return {
            heading: body?.querySelector('h1')?.innerText ?? null,
            bold: body?.querySelector('strong')?.innerText ?? null,
            link: body?.querySelector('a[href="https://example.com/docs"]')?.innerText ?? null,
            badLink: !!body?.querySelector('a[href^="javascript:"]'),
            remoteImage: body?.querySelector('.jsonl-valuebar__markdown-image-link')?.innerText ?? null,
            image: !!body?.querySelector('img'),
            unsafeAttr: !!body?.querySelector('[onclick]'),
            xss: !!window.__jsonlMarkdownXss,
            rawVisible: !!document.querySelector('.jsonl-valuebar__scroll'),
          };
        })())`),
      );
      expect(state.heading === "JSONL README", `Markdown heading: ${state.heading}`);
      expect(state.bold === "bold", `Markdown strong text: ${state.bold}`);
      expect(state.link === "docs", `safe Markdown link: ${state.link}`);
      expect(!state.badLink, "javascript: link survived sanitization");
      expect(
        state.remoteImage === "[Image: remote]",
        `remote image was not replaced with a link: ${state.remoteImage}`,
      );
      expect(!state.image, "a remote Markdown image survived as an img");
      expect(!state.unsafeAttr, "an event handler survived sanitization");
      expect(!state.xss, "Markdown executed inline script");
      expect(!state.rawVisible, "Formatted mode still rendered the raw chunks");

      await page.evaluate(`(() => {
        const tabs = [...document.querySelectorAll('.jsonl-valuebar__views [role="tab"]')];
        tabs.find((tab) => tab.textContent.trim() === 'Raw')?.click();
      })()`);
      const raw = await page.waitFor(
        `!!document.querySelector('.jsonl-valuebar__scroll')
          && (document.querySelector('.jsonl-valuebar__scroll')?.innerText.includes('# JSONL README') ?? false)`,
      );
      expect(raw, "Raw tab did not show the Markdown source");
      return "JSONL value panel renders sanitized Markdown with a Raw tab";
    },
  },
  {
    name: "jsonl-json-value",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 1);
      await page.evaluate(`(() => {
        const row = [...document.querySelectorAll('.jsonl-detail__tree .ant-tree-treenode')]
          .find((node) => node.innerText.startsWith('user'));
        row?.querySelector('.ant-tree-node-content-wrapper')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      const bar = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__toggle')`);
      expect(bar, "selecting a JSON object did not show the value bar");
      await page.evaluate(`document.querySelector('.jsonl-valuebar__toggle')?.click()`);
      const highlighted = await page.waitFor(
        `!!document.querySelector('.jsonl-valuebar__json-token--key')
          && !!document.querySelector('.jsonl-valuebar__json-token--string')`,
      );
      expect(highlighted, "the JSON container was not syntax-highlighted");
      const state = json(
        await page.evaluate(`JSON.stringify((() => {
          const formatted = [...document.querySelectorAll('.jsonl-valuebar__views [role="tab"]')]
            .find((tab) => tab.textContent.trim() === 'Formatted');
          return {
            keyTokens: document.querySelectorAll('.jsonl-valuebar__json-token--key').length,
            stringTokens: document.querySelectorAll('.jsonl-valuebar__json-token--string').length,
            formattedSelected: formatted?.getAttribute('aria-selected') ?? null,
            text: document.querySelector('.jsonl-valuebar__scroll')?.innerText ?? '',
            rawChunks: document.querySelectorAll('.jsonl-valuebar__chunk').length,
          };
        })())`),
      );
      expect(state.keyTokens > 0, "no key tokens in the formatted JSON");
      expect(state.stringTokens > 0, "no string tokens in the formatted JSON");
      expect(state.formattedSelected === "true", "Formatted tab is not selected by default");
      expect(
        state.text.includes('"name"') && state.text.includes('"alpha"'),
        "formatted JSON text is wrong",
      );
      expect(state.rawChunks === 0, "Formatted JSON still rendered raw chunks");

      await page.evaluate(`(() => {
        const tabs = [...document.querySelectorAll('.jsonl-valuebar__views [role="tab"]')];
        tabs.find((tab) => tab.textContent.trim() === 'Raw')?.click();
      })()`);
      const raw = await page.waitFor(`!!document.querySelector('.jsonl-valuebar__chunk')`);
      expect(raw, "Raw tab did not show the plain JSON chunks");
      return "JSONL value panel syntax-highlights JSON containers with a Raw tab";
    },
  },
];
