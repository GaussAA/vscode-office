import { expect, json, openParquet } from "../helpers.mjs";

/** One scenario: embedded media placeholders, auto-expanded cards, activation, zoom and Save As. */
export default [
  {
    name: "parquet-media",
    async run({ page, base }) {
      await openParquet(page, base, "?media=1");
      const grid = json(
        await page.evaluate(`JSON.stringify({
          picture: document.querySelector('.parquet-viewer__cell[data-cell="0:1"]')?.innerText ?? null,
          sound: document.querySelector('.parquet-viewer__cell[data-cell="0:2"]')?.innerText ?? null,
          clip: document.querySelector('.parquet-viewer__cell[data-cell="0:3"]')?.innerText ?? null,
          expanded: document.querySelector('.parquet-viewer__inspector') !== null,
        })`),
      );
      expect(/^\[image\/png · /.test(grid.picture ?? ""), `grid image is ${grid.picture}`);
      expect(/^\[audio\/wav · /.test(grid.sound ?? ""), `grid audio is ${grid.sound}`);
      expect(/^\[video\/mp4 · /.test(grid.clip ?? ""), `grid clip is ${grid.clip}`);
      expect(!grid.expanded, "a media value expanded the panel before selection");

      await page.evaluate(
        `document.querySelector('.parquet-viewer__cell[data-cell="0:1"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(150);
      const card = json(
        await page.evaluate(`JSON.stringify({
          expanded: document.querySelector('.parquet-viewer__inspector') !== null,
          kind: document.querySelector('.parquet-viewer__media-kind')?.innerText ?? null,
          meta: document.querySelector('.parquet-viewer__media-meta')?.innerText ?? null,
          activate: document.querySelector('.parquet-viewer__media-activate')?.innerText ?? null,
          video: document.querySelector('.parquet-viewer__media-video') !== null,
          body: document.querySelector('.parquet-viewer__inspector-body')?.innerText ?? null,
        })`),
      );
      expect(card.expanded, "selecting media did not auto-expand the value panel");
      expect(card.kind === "Image", `image card kind is ${card.kind}`);
      expect(/picture · image\/png · .*KB/.test(card.meta ?? ""), `image meta is ${card.meta}`);
      expect(card.activate === "View image", `image activation label is ${card.activate}`);
      expect(!card.video, "an image card created a video element");
      expect(
        card.body.includes("[image/png · ") && !card.body.includes("0x89"),
        `image body is ${card.body.slice(0, 100)}`,
      );

      await page.evaluate(
        `document.querySelector('.parquet-viewer__media-activate')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(700);
      const image = json(
        await page.evaluate(`JSON.stringify((() => {
          const img = document.querySelector('.parquet-viewer__media-image');
          return img ? { w: img.naturalWidth, h: img.naturalHeight, cls: img.className, meta: document.querySelector('.parquet-viewer__media-meta')?.innerText ?? '' } : null;
        })())`),
      );
      expect(image && image.w > 0 && image.h > 0, `image did not decode: ${JSON.stringify(image)}`);
      expect(!image.cls.includes("--original"), "image started at original size instead of fit");
      expect(/\d+×\d+/.test(image.meta), `image dimensions missing from meta: ${image.meta}`);

      await page.evaluate(
        `document.querySelector('.parquet-viewer__media-image-wrap')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(100);
      const zoomed = await page.evaluate(
        `document.querySelector('.parquet-viewer__media-image')?.className ?? ""`,
      );
      expect(
        zoomed.includes("parquet-viewer__media-image--original"),
        `image click did not toggle original size: ${zoomed}`,
      );

      await page.evaluate(
        `document.querySelector('.parquet-viewer__media-save')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(150);
      const saves = json(await page.evaluate(`JSON.stringify(window.__mediaSaveRequests ?? [])`));
      expect(saves.length === 1, `save emitted ${saves.length} requests`);
      expect(saves[0].fileName === "picture-row1.png", `save filename is ${saves[0].fileName}`);
      expect(saves[0].totalBytes > 1000, `save totalBytes is ${saves[0].totalBytes}`);
      expect(
        saves[0].chunkCount === Math.ceil(saves[0].totalBytes / (1024 * 1024)),
        `save chunk count is ${saves[0].chunkCount}`,
      );
      expect(
        saves[0].chunks === saves[0].chunkCount,
        `save delivered ${saves[0].chunks}/${saves[0].chunkCount} chunks`,
      );
      expect(saves[0].base64Length > 1000, `save base64 length is ${saves[0].base64Length}`);
      await page.evaluate(`(() => {
        window.__copied = [];
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: async (text) => { window.__copied.push(text); } },
        });
        document.querySelector('.parquet-viewer__inspector-actions button[aria-label="Copy value"]')?.click();
      })()`);
      await page.sleep(80);
      const copied = json(await page.evaluate(`JSON.stringify(window.__copied ?? [])`));
      expect(copied.length === 1, `media copy emitted ${copied.length} values`);
      expect(
        copied[0].startsWith("[image/png") && copied[0].length < 100,
        `media copy is not the bounded placeholder: ${copied[0]?.slice(0, 80)}`,
      );

      await page.evaluate(
        `document.querySelector('.parquet-viewer__cell[data-cell="0:2"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(150);
      const audioCard = json(
        await page.evaluate(`JSON.stringify({
          kind: document.querySelector('.parquet-viewer__media-kind')?.innerText ?? null,
          activate: document.querySelector('.parquet-viewer__media-activate')?.innerText ?? null,
        })`),
      );
      expect(audioCard.kind === "Audio", `audio card kind is ${audioCard.kind}`);
      expect(
        audioCard.activate === "Play audio",
        `audio activation label is ${audioCard.activate}`,
      );
      await page.evaluate(
        `document.querySelector('.parquet-viewer__media-activate')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(700);
      const audio = json(
        await page.evaluate(`JSON.stringify((() => {
          const a = document.querySelector('.parquet-viewer__media-audio');
          return a ? { ready: a.readyState, d: a.duration, meta: document.querySelector('.parquet-viewer__media-meta')?.innerText ?? '' } : null;
        })())`),
      );
      expect(
        audio && audio.ready >= 1 && audio.d > 0,
        `WAV did not load metadata: ${JSON.stringify(audio)}`,
      );
      expect(/s$/.test(audio.meta), `audio duration missing from meta: ${audio.meta}`);

      await page.evaluate(
        `document.querySelector('.parquet-viewer__cell[data-cell="0:3"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(150);
      const clip = json(
        await page.evaluate(`JSON.stringify({
          kind: document.querySelector('.parquet-viewer__media-kind')?.innerText ?? null,
          activate: document.querySelector('.parquet-viewer__media-activate')?.innerText ?? null,
          path: document.querySelector('.parquet-viewer__media-meta')?.innerText ?? null,
        })`),
      );
      expect(
        clip.kind === "Video" && clip.activate === "Play video",
        `clip card is ${JSON.stringify(clip)}`,
      );
      expect(/^clip · video\/mp4/.test(clip.path ?? ""), `clip path is ${clip.path}`);
      return "placeholders → auto-expanded media cards → image fit/original, WAV metadata, Save As request";
    },
  },
  {
    name: "parquet-detail-layout",
    async run({ page, base }) {
      await openParquet(page, base, "?media=1");
      const measure = async () =>
        json(
          await page.evaluate(`JSON.stringify((() => {
            const rect = (selector) => {
              const element = document.querySelector(selector);
              if (!element) return null;
              const box = element.getBoundingClientRect();
              return { top: Math.round(box.top), bottom: Math.round(box.bottom), width: Math.round(box.width), height: Math.round(box.height) };
            };
            const split = document.querySelector('.parquet-viewer__detail-split');
            const activeTab = document.querySelector('.parquet-viewer__detail-tab[aria-selected="true"]');
            return {
              detail: rect('.parquet-viewer__detail'),
              body: rect('.parquet-viewer__body'),
              table: rect('.parquet-viewer__table-wrap'),
              footer: rect('.parquet-viewer__bottombar'),
              media: rect('.parquet-viewer__detail-media'),
              text: rect('.parquet-viewer__detail-text'),
              split: split ? getComputedStyle(split).gridTemplateColumns : null,
              tabs: document.querySelectorAll('.parquet-viewer__detail-tab').length,
              activeTab: activeTab?.innerText ?? null,
              pageSize: document.querySelector('[data-page-size]')?.getAttribute('data-page-size'),
              image: (() => { const image = document.querySelector('.parquet-viewer__media-image'); return image ? { width: image.getBoundingClientRect().width, maxHeight: getComputedStyle(image).maxHeight } : null; })(),
            };
          })())`),
        );
      const clickCell = async (cell) => {
        await page.evaluate(
          `document.querySelector('.parquet-viewer__cell[data-cell="${cell}"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
        );
      };

      let state = await measure();
      expect(state.detail === null, "the detail panel started open instead of closed");
      const pageSizeClosed = state.pageSize;

      await clickCell("0:1");
      expect(
        await page.waitFor(`!!document.querySelector('.parquet-viewer__detail')`, 4000),
        "media selection did not auto-open the detail panel",
      );
      expect(
        await page.waitFor(
          `Number(document.querySelector('[data-page-size]')?.getAttribute('data-page-size') ?? 0) < ${Number(pageSizeClosed)}`,
          4000,
        ),
        "opening the in-flow panel never re-paged the table",
      );
      await page.sleep(200);
      state = await measure();
      expect(
        Math.abs(state.detail.height - 0.55 * 850) <= 4,
        `default detail height is ${state.detail.height}, expected 55vh`,
      );
      expect(
        state.table.bottom <= state.detail.top + 1,
        `table overlaps in-flow detail (${state.table.bottom} > ${state.detail.top})`,
      );
      expect(
        state.detail.bottom <= state.footer.top + 1,
        `in-flow detail overlaps bottom bar (${state.detail.bottom} > ${state.footer.top})`,
      );
      expect(
        Number(state.pageSize) < Number(pageSizeClosed),
        `in-flow detail did not shrink the paged table (${pageSizeClosed} → ${state.pageSize})`,
      );
      expect(
        state.media && state.text && state.media.top === state.text.top,
        "media and text panes are not side by side",
      );
      expect(
        state.media.width > state.text.width && /px 6px /.test(state.split ?? ""),
        `media split is ${state.split}, widths ${state.media?.width}/${state.text?.width}`,
      );

      await page.evaluate(
        `document.querySelector('.parquet-viewer__media-activate')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.waitFor(`!!document.querySelector('.parquet-viewer__media-image')`, 4000);
      await page.sleep(300);
      state = await measure();
      expect(
        state.image && state.image.maxHeight === "none" && state.image.width > 100,
        `image still has a fixed height cap: ${JSON.stringify(state.image)}`,
      );

      // Bottom bar summary toggles the panel; close and reopen keep the selection.
      await page.evaluate(
        `document.querySelector('.parquet-viewer__selection-value')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!document.querySelector('.parquet-viewer__detail')`, 2000),
        "clicking the bottom summary did not close the detail panel",
      );
      await page.evaluate(
        `document.querySelector('.parquet-viewer__selection-value')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!!document.querySelector('.parquet-viewer__detail')`, 2000),
        "clicking the bottom summary did not reopen the detail panel",
      );
      await page.sleep(150);

      const handleCenter = async (selector) =>
        json(
          await page.evaluate(
            `JSON.stringify((() => { const r = document.querySelector('${selector}')?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })())`,
          ),
        );

      // Drag the top edge up: the panel grows and the table viewport shrinks, in flow.
      state = await measure();
      const beforeHeight = state.detail.height;
      const beforeTableHeight = state.body.height;
      let handle = await handleCenter(".parquet-viewer__detail-resize--height");
      await page.drag(handle.x, handle.y, handle.x, handle.y - 80);
      await page.sleep(250);
      let grown = await measure();
      expect(
        grown.detail.height >= beforeHeight + 60,
        `height drag only moved ${beforeHeight} → ${grown.detail.height}`,
      );
      expect(
        grown.body.height <= beforeTableHeight - 60,
        `height drag did not shrink the table viewport: ${beforeTableHeight} → ${grown.body.height}`,
      );
      expect(
        grown.detail.bottom <= grown.footer.top + 1,
        "grown detail panel overlaps the bottom bar",
      );

      // Drag far up: clamp at 85vh and never take the table below its 160px floor.
      handle = await handleCenter(".parquet-viewer__detail-resize--height");
      await page.drag(handle.x, handle.y, handle.x, 50);
      await page.sleep(250);
      const maxed = await measure();
      expect(maxed.detail.height <= 0.85 * 850 + 3, `panel exceeded 85vh: ${maxed.detail.height}`);
      expect(maxed.body.height >= 160, `table dropped below 160px: ${maxed.body.height}`);
      expect(maxed.body.bottom <= maxed.detail.top + 1, "maxed panel overlaps table");

      await page.evaluate(
        `document.querySelector('.parquet-viewer__detail-resize--height')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
      );
      await page.sleep(200);
      const resetHeight = await measure();
      expect(
        Math.abs(resetHeight.detail.height - 0.55 * 850) <= 4,
        `double-click did not reset height to 55vh: ${resetHeight.detail.height}`,
      );

      // Drag the vertical divider left: media narrows, text widens.
      const wideMedia = resetHeight.media.width;
      const wideText = resetHeight.text.width;
      handle = await handleCenter(".parquet-viewer__detail-resize--media");
      await page.drag(handle.x, handle.y, handle.x - 140, handle.y);
      await page.sleep(250);
      const narrower = await measure();
      expect(
        narrower.media.width <= wideMedia - 90,
        `media divider drag only moved ${wideMedia} → ${narrower.media.width}`,
      );
      expect(
        narrower.text.width >= wideText + 90,
        `text pane did not widen: ${wideText} → ${narrower.text.width}`,
      );
      expect(
        narrower.media.top === narrower.text.top && narrower.media.bottom === narrower.text.bottom,
        "split panes lost their shared height",
      );

      await page.evaluate(
        `document.querySelector('.parquet-viewer__detail-resize--media')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
      );
      await page.sleep(200);
      const resetSplit = await measure();
      expect(
        Math.abs(resetSplit.media.width - wideMedia) <= 6,
        `double-click did not reset media share: ${resetSplit.media.width} vs ${wideMedia}`,
      );

      // Keyboard: 2% steps on both handles; then reload to prove per-file persistence.
      await page.evaluate(
        `document.querySelector('.parquet-viewer__detail-resize--media').focus()`,
      );
      await page.press("ArrowLeft");
      await page.sleep(150);
      const keyedSplit = await measure();
      expect(
        keyedSplit.media.width < resetSplit.media.width &&
          keyedSplit.text.width > resetSplit.text.width,
        "ArrowLeft on the media divider did not move it left",
      );
      await page.evaluate(
        `document.querySelector('.parquet-viewer__detail-resize--height').focus()`,
      );
      await page.press("ArrowUp");
      await page.sleep(150);
      const keyedHeight = await measure();
      expect(
        keyedHeight.detail.height > resetSplit.detail.height,
        "ArrowUp on the height handle did not enlarge the panel",
      );

      await openParquet(page, base, "?media=1", { keepUiState: true });
      await page.sleep(300);
      const reloadedClosed = await measure();
      expect(
        reloadedClosed.detail === null,
        "panel open state was persisted instead of starting closed",
      );
      await clickCell("0:1");
      expect(
        await page.waitFor(`!!document.querySelector('.parquet-viewer__detail')`, 4000),
        "media did not auto-open after reload",
      );
      await page.sleep(200);
      const restored = await measure();
      expect(
        Math.abs(restored.detail.height - keyedHeight.detail.height) <= 3,
        `detail height was not restored: ${keyedHeight.detail.height} → ${restored.detail.height}`,
      );
      expect(
        Math.abs(restored.media.width - keyedSplit.media.width) <= 6,
        `media ratio was not restored: ${keyedSplit.media.width} → ${restored.media.width}`,
      );

      // Narrow: Media/Text tabs replace the split; a new media selection returns to Media.
      await page.setViewport(800, 850);
      await page.sleep(300);
      let narrow = await measure();
      expect(
        narrow.split === null && narrow.tabs === 2,
        `narrow layout still splits (tabs ${narrow.tabs}, split ${narrow.split})`,
      );
      expect(
        narrow.activeTab === "Media" && narrow.media && !narrow.text,
        `narrow default is not Media: ${JSON.stringify(narrow)}`,
      );
      await page.evaluate(
        `[...document.querySelectorAll('.parquet-viewer__detail-tab')].find((button) => button.innerText === 'Text')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(150);
      narrow = await measure();
      expect(
        narrow.activeTab === "Text" && narrow.text && !narrow.media,
        `narrow Text tab did not switch panes: ${JSON.stringify(narrow)}`,
      );
      await clickCell("0:2");
      await page.sleep(300);
      narrow = await measure();
      expect(
        narrow.activeTab === "Media" && narrow.media && !narrow.text,
        `new media selection did not reset to Media: ${JSON.stringify(narrow)}`,
      );
      await page.setViewport(1500, 850);
      await page.sleep(300);
      const widened = await measure();
      expect(
        widened.tabs === 0 && widened.split && widened.media && widened.text,
        "widening did not restore the two-pane split",
      );
      expect(
        Math.abs(widened.media.width - keyedSplit.media.width) <= 6,
        `split ratio changed after narrow trip: ${keyedSplit.media.width} → ${widened.media.width}`,
      );

      // Ordinary values keep a single full-width text pane, with the same 55vh resizable panel.
      await openParquet(page, base, "?mixed=1");
      await page.sleep(200);
      await clickCell("0:1");
      await page.sleep(150);
      expect((await measure()).detail === null, "an ordinary value auto-opened the detail panel");
      await page.evaluate(
        `document.querySelector('.parquet-viewer__selection-value')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!!document.querySelector('.parquet-viewer__detail')`, 2000),
        "ordinary value did not open the detail panel from the bottom bar",
      );
      await page.sleep(200);
      const ordinary = await measure();
      expect(
        ordinary.split === null && ordinary.tabs === 0 && ordinary.media === null && ordinary.text,
        "ordinary value got media panes",
      );
      expect(
        Math.abs(ordinary.text.width - ordinary.detail.width) <= 2,
        `ordinary text is not full width: ${ordinary.text.width}/${ordinary.detail.width}`,
      );
      expect(
        Math.abs(ordinary.detail.height - 0.55 * 850) <= 4,
        `ordinary detail is not 55vh: ${ordinary.detail.height}`,
      );
      expect(
        ordinary.table.bottom <= ordinary.detail.top + 1 &&
          ordinary.detail.bottom <= ordinary.footer.top + 1,
        "ordinary detail is not in flow",
      );
      return "in-flow 55vh panel → 55/45 split → drag/keyboard/reset → per-file persistence → narrow Media/Text tabs → ordinary single pane";
    },
  },
  {
    name: "parquet-markdown",
    async run({ page, base }) {
      await openParquet(page, base, "?markdown=1");
      await page.evaluate(
        `document.querySelector('.parquet-viewer__cell[data-cell="0:1"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(150);
      expect(
        await page.evaluate(`!document.querySelector('.parquet-viewer__detail')`),
        "plain selection auto-opened the detail panel",
      );
      await page.evaluate(
        `document.querySelector('.parquet-viewer__selection-value')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!!document.querySelector('.parquet-viewer__detail')`, 2000),
        "markdown detail did not open",
      );
      expect(
        await page.waitFor(`!!document.querySelector('.parquet-viewer__markdown-body h1')`, 4000),
        "markdown heading was not rendered",
      );
      await page.sleep(200);

      const rendered = json(
        await page.evaluate(`JSON.stringify((() => {
          const body = document.querySelector('.parquet-viewer__markdown-body');
          const actions = [...document.querySelectorAll('.parquet-viewer__inspector-actions button')];
          return {
            h1: body?.querySelector('h1')?.innerText ?? null,
            h2: body?.querySelectorAll('h2').length ?? 0,
            bold: body?.querySelector('strong')?.innerText ?? null,
            tableRows: body?.querySelectorAll('table tr').length ?? 0,
            code: body?.querySelector('pre code')?.innerText ?? null,
            link: body?.querySelector('a[href="https://example.com/docs"]')?.getAttribute('target') ?? null,
            badLinkHref: body?.querySelector('a[href*="javascript"]')?.getAttribute('href') ?? null,
            remoteImageLink: [...(body?.querySelectorAll('a.parquet-viewer__markdown-image-link') ?? [])].find((a) => a.innerText.includes('remote badge'))?.getAttribute('href') ?? null,
            inlineImages: body?.querySelectorAll('img').length ?? 0,
            scriptCount: body?.querySelectorAll('script').length ?? 0,
            hasOnError: [...(body?.querySelectorAll('*') ?? [])].some((el) => el.hasAttribute('onerror')),
            xss: typeof window.__mdXss,
            text: body?.innerText ?? '',
            button: actions[0]?.innerText ?? null,
          };
        })())`),
      );
      expect(rendered.h1 === "Demo README", `markdown h1 is ${rendered.h1}`);
      expect(rendered.bold === "bold", `markdown bold is ${rendered.bold}`);
      expect(rendered.tableRows === 2, `markdown table rendered ${rendered.tableRows} rows`);
      expect(rendered.code?.includes("const answer = 42"), `fenced code is ${rendered.code}`);
      expect(rendered.link === "_blank", `external markdown link is ${rendered.link}`);
      expect(rendered.badLinkHref === null, `javascript link survived: ${rendered.badLinkHref}`);
      expect(
        rendered.remoteImageLink === "https://example.com/badge.png",
        `remote image is not a safe link: ${rendered.remoteImageLink}`,
      );
      expect(rendered.inlineImages === 1, `inline data image count is ${rendered.inlineImages}`);
      expect(
        rendered.scriptCount === 0 && rendered.hasOnError === false && rendered.xss === "undefined",
        `markdown XSS survived: ${JSON.stringify(rendered)}`,
      );
      expect(
        !rendered.text.includes("pretty_name") && !rendered.text.includes("license: mit"),
        "YAML frontmatter leaked into rendered Markdown",
      );
      expect(rendered.button === "Markdown", `formatted Markdown toggle is ${rendered.button}`);

      const beforeOpens = json(
        await page.evaluate(`JSON.stringify(window.__openExternalCalls ?? [])`),
      );
      await page.evaluate(
        `document.querySelector('.parquet-viewer__markdown-body a[href="https://example.com/docs"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))`,
      );
      await page.sleep(100);
      const afterOpens = json(
        await page.evaluate(`JSON.stringify(window.__openExternalCalls ?? [])`),
      );
      expect(
        afterOpens.length === beforeOpens.length + 1 &&
          afterOpens.at(-1) === "https://example.com/docs",
        `markdown link did not reach openExternal: ${JSON.stringify(afterOpens)}`,
      );

      // Raw shows the Markdown source (not JSON-escaped); toggle back re-renders.
      await page.evaluate(
        `[...document.querySelectorAll('.parquet-viewer__inspector-actions button')][0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(200);
      const raw = json(
        await page.evaluate(
          `JSON.stringify({ rendered: !!document.querySelector('.parquet-viewer__markdown-body'), body: document.querySelector('.parquet-viewer__inspector-body')?.innerText ?? '', button: document.querySelector('.parquet-viewer__inspector-actions button')?.innerText ?? '' })`,
        ),
      );
      expect(
        !raw.rendered &&
          raw.body.includes("# Demo README") &&
          raw.body.includes("---") &&
          raw.body.includes("pretty_name"),
        `Markdown Raw is not source: ${JSON.stringify(raw).slice(0, 300)}`,
      );
      expect(raw.button === "Raw", `raw button is ${raw.button}`);
      await page.evaluate(
        `[...document.querySelectorAll('.parquet-viewer__inspector-actions button')][0]?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!!document.querySelector('.parquet-viewer__markdown-body h1')`, 4000),
        "Markdown did not re-render after Raw toggle",
      );

      // Plain prose with a URL must stay plain (no Markdown heuristic false positive).
      await page.evaluate(
        `document.querySelector('.parquet-viewer__cell[data-cell="0:2"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(250);
      const plain = json(
        await page.evaluate(
          `JSON.stringify({ rendered: !!document.querySelector('.parquet-viewer__markdown-body'), body: document.querySelector('.parquet-viewer__inspector-body')?.innerText ?? '', button: document.querySelector('.parquet-viewer__inspector-actions button')?.innerText ?? '' })`,
        ),
      );
      expect(
        !plain.rendered && plain.body.includes("Taken from: https://"),
        `plain prose was misrendered as Markdown: ${JSON.stringify(plain)}`,
      );
      expect(plain.button === "Formatted", `plain toggle label is ${plain.button}`);
      return "Markdown heading/bold/table/code/link rendered → frontmatter hidden → unsafe HTML/JS stripped → raw source toggle → plain URL stays text";
    },
  },
];
