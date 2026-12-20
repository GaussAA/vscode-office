import { expect, json, jumpJsonl, openJson, openJsonl } from "../helpers.mjs";

/** Inline data-URL images in the shared JSONL/JSON value panel. */
export default [
  {
    name: "jsonl-embedded-image",
    async run({ page, base }) {
      await openJsonl(page, base);
      await jumpJsonl(page, 17);
      expect(
        await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`, 4000),
        "image entry tree did not render",
      );

      const tree = json(
        await page.evaluate(`JSON.stringify((() => {
          const values = [...document.querySelectorAll('.jsonl-detail__tree .jsonl-val')].map((n) => n.innerText);
          return {
            imageValues: values.filter((text) => text.startsWith('[image/')),
            base64Visible: values.some((text) => text.includes('data:image')),
            remote: values.find((text) => text.includes('example.com/picture.jpg')) ?? null,
          };
        })())`),
      );
      expect(
        tree.imageValues.includes("[image/png · 178 B]"),
        `valid image tree summary: ${JSON.stringify(tree.imageValues)}`,
      );
      expect(
        tree.imageValues.includes("[image/png · 3 B]"),
        `broken image tree summary: ${JSON.stringify(tree.imageValues)}`,
      );
      expect(!tree.base64Visible, "tree still exposes raw data URL text");
      expect(
        tree.remote?.includes("example.com/picture.jpg"),
        `remote URL summary: ${tree.remote}`,
      );

      const selectTreeValue = async (needle) => {
        const clicked = await page.evaluate(`(() => {
          const value = [...document.querySelectorAll('.jsonl-detail__tree .jsonl-val')]
            .find((node) => node.innerText.includes(${JSON.stringify(needle)}));
          const row = value?.closest('.ant-tree-treenode');
          const wrapper = row?.querySelector('.ant-tree-node-content-wrapper');
          if (!wrapper) return false;
          wrapper.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          return true;
        })()`);
        expect(clicked, `tree value containing ${needle} was not found`);
      };

      await selectTreeValue("178 B");
      expect(
        await page.waitFor(`!!document.querySelector('.jsonl-valuebar__image')`, 4000),
        "selecting an image leaf did not auto-open the image",
      );
      expect(
        await page.waitFor(
          `document.querySelector('.jsonl-valuebar__image')?.naturalWidth === 4`,
          4000,
        ),
        "image did not decode to 4×4",
      );
      const opened = json(
        await page.evaluate(`JSON.stringify({
          expanded: document.querySelector('.jsonl-valuebar__toggle')?.getAttribute('aria-expanded'),
          path: document.querySelector('.jsonl-valuebar__path')?.innerText ?? null,
          preview: document.querySelector('.jsonl-valuebar__preview')?.innerText ?? null,
          count: document.querySelector('.jsonl-valuebar__count')?.innerText ?? null,
          tabs: [...document.querySelectorAll('.jsonl-valuebar__view')].map((b) => ({ text: b.innerText, selected: b.getAttribute('aria-selected') })),
          meta: document.querySelector('.jsonl-valuebar__image-meta')?.innerText ?? null,
          width: document.querySelector('.jsonl-valuebar__image')?.naturalWidth ?? 0,
          height: document.querySelector('.jsonl-valuebar__image')?.naturalHeight ?? 0,
          original: document.querySelector('.jsonl-valuebar__image')?.classList.contains('jsonl-valuebar__image--original') ?? null,
        })`),
      );
      expect(opened.expanded === "true", "image selection did not auto-open the value panel");
      expect(opened.path === "image_url.url", `image path is ${opened.path}`);
      expect(opened.preview === "[image/png · 178 B]", `bar preview is ${opened.preview}`);
      expect(opened.count === null, `image leaf still shows raw char count: ${opened.count}`);
      expect(
        opened.tabs.length === 2 &&
          opened.tabs[0].text === "Image" &&
          opened.tabs[0].selected === "true" &&
          opened.tabs[1].text === "Raw" &&
          opened.tabs[1].selected === "false",
        `image tabs: ${JSON.stringify(opened.tabs)}`,
      );
      expect(
        /image\/png · 4×4 · 178 B/.test(opened.meta ?? ""),
        `image metadata is ${opened.meta}`,
      );
      expect(
        opened.width === 4 && opened.height === 4 && opened.original === false,
        `image fit state: ${JSON.stringify(opened)}`,
      );
      const saveLabel = await page.evaluate(
        `document.querySelector('.jsonl-valuebar__save')?.innerText ?? null`,
      );
      expect(saveLabel === "Save as…", `inline image save label is ${saveLabel}`);
      await page.evaluate(`document.querySelector('.jsonl-valuebar__save')?.click()`);
      await page.sleep(150);
      const saves = json(await page.evaluate(`JSON.stringify(window.__mediaSaveRequests ?? [])`));
      expect(saves.length === 1, `inline image save emitted ${saves.length} requests`);
      expect(
        /^image-\d+\.png$/.test(saves[0].fileName),
        `inline image save name is ${saves[0].fileName}`,
      );
      expect(saves[0].totalBytes === 178, `inline image save bytes is ${saves[0].totalBytes}`);
      expect(
        saves[0].chunkCount === 1 && saves[0].chunks === 1,
        `inline image save chunks: ${JSON.stringify(saves[0])}`,
      );

      await page.evaluate(
        `document.querySelector('.jsonl-valuebar__image-stage')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(100);
      const zoomed = await page.evaluate(
        `document.querySelector('.jsonl-valuebar__image')?.classList.contains('jsonl-valuebar__image--original') ?? false`,
      );
      expect(zoomed, "clicking the image did not toggle original size");
      await page.evaluate(
        `document.querySelector('.jsonl-valuebar__image-stage')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      await page.sleep(100);
      expect(
        await page.evaluate(
          `!document.querySelector('.jsonl-valuebar__image')?.classList.contains('jsonl-valuebar__image--original')`,
        ),
        "second click did not return to fit",
      );

      // Raw shows the complete data URL and removes the image element.
      await page.evaluate(
        `[...document.querySelectorAll('.jsonl-valuebar__view')].find((b) => b.innerText === 'Raw')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!!document.querySelector('.jsonl-valuebar__scroll')`, 2000),
        "Raw tab did not show the text pane",
      );
      const raw = json(
        await page.evaluate(`JSON.stringify({
          text: document.querySelector('.jsonl-valuebar__scroll')?.textContent ?? '',
          image: !!document.querySelector('.jsonl-valuebar__image'),
          selected: [...document.querySelectorAll('.jsonl-valuebar__view')].find((b) => b.getAttribute('aria-selected') === 'true')?.innerText ?? null,
        })`),
      );
      expect(
        raw.text.startsWith("data:image/png;base64,iVBORw0KGgo") && raw.text.length > 200,
        `Raw image text is ${raw.text.slice(0, 50)} (${raw.text.length})`,
      );
      expect(
        !raw.image && raw.selected === "Raw",
        `Raw state is ${JSON.stringify({ image: raw.image, selected: raw.selected })}`,
      );
      await page.evaluate(
        `[...document.querySelectorAll('.jsonl-valuebar__view')].find((b) => b.innerText === 'Image')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!!document.querySelector('.jsonl-valuebar__image')`, 2000),
        "Image tab did not return to the image",
      );

      // Broken data URL: error in Image view, Raw still available; selecting another image resets to Image.
      await selectTreeValue("3 B");
      expect(
        await page.waitFor(`!!document.querySelector('.jsonl-valuebar__image-error')`, 4000),
        "broken data URL did not show the image error",
      );
      const failed = json(
        await page.evaluate(`JSON.stringify({
          selected: [...document.querySelectorAll('.jsonl-valuebar__view')].find((b) => b.getAttribute('aria-selected') === 'true')?.innerText ?? null,
          error: document.querySelector('.jsonl-valuebar__image-error')?.innerText ?? null,
          image: !!document.querySelector('.jsonl-valuebar__image'),
        })`),
      );
      expect(
        failed.selected === "Image" && !failed.image && failed.error?.includes("Could not load"),
        `broken image state is ${JSON.stringify(failed)}`,
      );
      await page.evaluate(
        `[...document.querySelectorAll('.jsonl-valuebar__view')].find((b) => b.innerText === 'Raw')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(
          `document.querySelector('.jsonl-valuebar__scroll')?.textContent.includes('data:image/png;base64,AAAA')`,
          2000,
        ),
        "broken image Raw tab does not show its data URL",
      );

      await selectTreeValue("178 B");
      expect(
        await page.waitFor(
          `document.querySelector('.jsonl-valuebar__image')?.naturalWidth === 4`,
          4000,
        ),
        "switching back to a valid image did not reset to Image",
      );
      expect(
        await page.evaluate(
          `[...document.querySelectorAll('.jsonl-valuebar__view')].find((b) => b.getAttribute('aria-selected') === 'true')?.innerText === 'Image'`,
        ),
        "Image/Raw mode was not reset on selection change",
      );

      // A remote image URL stays plain text and does not auto-open the panel.
      await page.evaluate(
        `document.querySelector('.jsonl-valuebar__toggle')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!document.querySelector('.jsonl-valuebar__body')`, 2000),
        "could not close the value panel",
      );
      await selectTreeValue("example.com/picture.jpg");
      await page.sleep(150);
      const remoteClosed = json(
        await page.evaluate(`JSON.stringify({
          expanded: document.querySelector('.jsonl-valuebar__toggle')?.getAttribute('aria-expanded'),
          body: !!document.querySelector('.jsonl-valuebar__body'),
          preview: document.querySelector('.jsonl-valuebar__preview')?.innerText ?? null,
        })`),
      );
      expect(
        remoteClosed.expanded === "false" && !remoteClosed.body,
        `plain remote URL auto-opened: ${JSON.stringify(remoteClosed)}`,
      );
      expect(
        remoteClosed.preview?.includes("https://example.com/picture.jpg"),
        `remote URL preview is ${remoteClosed.preview}`,
      );
      await page.evaluate(
        `document.querySelector('.jsonl-valuebar__toggle')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(`!!document.querySelector('.jsonl-valuebar__scroll')`, 2000),
        "plain remote URL panel did not open",
      );
      expect(
        await page.evaluate(
          `!document.querySelector('.jsonl-valuebar__views') && (document.querySelector('.jsonl-valuebar__scroll')?.textContent ?? '').includes('https://example.com/picture.jpg')`,
        ),
        "remote URL was rendered as an image or lost its text",
      );
      return "tree/bar image summaries → auto-open Image → 4×4 decode + zoom + Raw → broken error → selection resets to Image → remote URL stays text";
    },
  },
  {
    name: "json-preview-embedded-image",
    async run({ page, base }) {
      // The JSON command preview uses the same EntryDetail/EntryValuePanel as JSONL.
      await openJson(page, base, "array", "&nested=1");
      expect(
        await page.waitFor(`!!document.querySelector('.jsonl-detail__tree')`, 4000),
        "JSON preview tree did not render",
      );
      const clicked = await page.evaluate(`(() => {
        const value = [...document.querySelectorAll('.jsonl-detail__tree .jsonl-val')]
          .find((node) => node.innerText.startsWith("[image/png"));
        const wrapper = value?.closest('.ant-tree-treenode')?.querySelector('.ant-tree-node-content-wrapper');
        if (!wrapper) return false;
        wrapper.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        return true;
      })()`);
      expect(clicked, "JSON preview image leaf was not found in the tree");
      expect(
        await page.waitFor(
          `document.querySelector('.jsonl-valuebar__image')?.naturalWidth === 4`,
          4000,
        ),
        "JSON preview did not auto-open/decode the inline image",
      );
      const state = json(
        await page.evaluate(`JSON.stringify({
          path: document.querySelector('.jsonl-valuebar__path')?.innerText ?? null,
          preview: document.querySelector('.jsonl-valuebar__preview')?.innerText ?? null,
          expanded: document.querySelector('.jsonl-valuebar__toggle')?.getAttribute('aria-expanded'),
          tabs: document.querySelectorAll('.jsonl-valuebar__view').length,
          meta: document.querySelector('.jsonl-valuebar__image-meta')?.innerText ?? null,
        })`),
      );
      expect(state.path === "inline_image", `JSON image path is ${state.path}`);
      expect(
        state.preview === "[image/png · 178 B]" && state.expanded === "true" && state.tabs === 2,
        `JSON image state: ${JSON.stringify(state)}`,
      );
      expect(/image\/png · 4×4 · 178 B/.test(state.meta ?? ""), `JSON image meta is ${state.meta}`);
      const saveLabel = await page.evaluate(
        `document.querySelector('.jsonl-valuebar__save')?.innerText ?? null`,
      );
      expect(saveLabel === "Save as…", `JSON inline image save label is ${saveLabel}`);
      await page.evaluate(`document.querySelector('.jsonl-valuebar__save')?.click()`);
      await page.sleep(150);
      const saves = json(await page.evaluate(`JSON.stringify(window.__mediaSaveRequests ?? [])`));
      expect(saves.length === 1, `JSON inline image save emitted ${saves.length} requests`);
      expect(
        saves[0].totalBytes === 178 && saves[0].chunks === 1,
        `JSON inline image save: ${JSON.stringify(saves[0])}`,
      );
      await page.evaluate(
        `[...document.querySelectorAll('.jsonl-valuebar__view')].find((b) => b.innerText === 'Raw')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(
          `(document.querySelector('.jsonl-valuebar__scroll')?.textContent ?? '').includes('data:image/png;base64,iVBORw0KGgo')`,
          2000,
        ),
        "JSON preview Raw tab did not show the data URL",
      );
      return "JSON array preview: inline image leaf shows summary, auto-opens, decodes 4×4, Raw works";
    },
  },
  {
    name: "jsonl-audio-value",
    async run({ page, base }) {
      await openJsonl(page, base, "dark", "&audio=1");
      await jumpJsonl(page, 18);
      await page.evaluate(`(() => {
        const value = [...document.querySelectorAll('.jsonl-detail__tree .jsonl-val')]
          .find((node) => node.innerText.includes('audio/wav'));
        const wrapper = value?.closest('.ant-tree-treenode')?.querySelector('.ant-tree-node-content-wrapper');
        wrapper?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      })()`);
      const previewed = await page.waitFor(
        `!!document.querySelector('.jsonl-valuebar__audio')`,
        4000,
      );
      expect(previewed, "audio data URL did not auto-open its preview");
      const state = json(
        await page.evaluate(`JSON.stringify({
          path: document.querySelector('.jsonl-valuebar__path')?.innerText ?? null,
          preview: document.querySelector('.jsonl-valuebar__preview')?.innerText ?? null,
          expanded: document.querySelector('.jsonl-valuebar__toggle')?.getAttribute('aria-expanded'),
          tabs: document.querySelectorAll('.jsonl-valuebar__view').length,
          meta: document.querySelector('.jsonl-valuebar__image-meta')?.innerText ?? null,
          controls: document.querySelector('.jsonl-valuebar__audio')?.hasAttribute('controls') ?? false,
          autoplay: document.querySelector('.jsonl-valuebar__audio')?.hasAttribute('autoplay') ?? false,
        })`),
      );
      expect(state.path === "audio", `audio path is ${state.path}`);
      expect(
        state.preview === "[audio/wav · 52 B]" && state.expanded === "true" && state.tabs === 2,
        `audio state: ${JSON.stringify(state)}`,
      );
      expect(state.meta === "audio/wav · 52 B", `audio meta is ${state.meta}`);
      expect(state.controls && !state.autoplay, "audio preview controls/autoplay contract broke");
      await page.evaluate(`document.querySelector('.jsonl-valuebar__save')?.click()`);
      await page.sleep(150);
      const saves = json(await page.evaluate(`JSON.stringify(window.__mediaSaveRequests ?? [])`));
      expect(saves.length === 1, `audio save emitted ${saves.length} requests`);
      expect(
        saves[0].fileName === "media-18.wav" && saves[0].totalBytes === 52 && saves[0].chunks === 1,
        `audio save: ${JSON.stringify(saves[0])}`,
      );
      await page.evaluate(
        `[...document.querySelectorAll('.jsonl-valuebar__view')].find((b) => b.innerText === 'Raw')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))`,
      );
      expect(
        await page.waitFor(
          `(document.querySelector('.jsonl-valuebar__scroll')?.textContent ?? '').includes('data:audio/wav;base64,UklGR')`,
          2000,
        ),
        "audio Raw tab did not show the data URL",
      );
      return "audio data URL shows shared media metadata, previews without autoplay, saves as .wav and keeps Raw";
    },
  },
];
