/**
 * Standalone harness for the webviews.
 *
 * The extension normally injects a `postMessage` bridge and a theme. Here we serve the
 * built HTML from `out/webview` and fake that bridge in the page, so the real bundles run
 * without VS Code. Parquet fixtures are served with Range support and counted in `/stats`,
 * which is how the lazy-loading behaviour is asserted.
 */
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { repoRoot } from "./fixtures.mjs";

const WEBVIEW_ROOT = join(repoRoot, "out", "webview");

// 4×4 PNG (178 bytes), shared by the JSONL and JSON preview fixtures. Its base64 does not
// contain the common search terms id/processed, so adding it does not change search-hit badges.
const TINY_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAABHSURBVBhXBcGhDYAADEXB71EYFAaSBoUBg8KgqKlhj27UDTvD406SMA24JlILUoxYzHhsZBxItWK143WR9SD1ifWN90v2xw9KgR1xzoG88QAAAABJRU5ErkJggg==";
const TINY_WAV =
  "data:audio/wav;base64,UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQgAAACAgICAgICAgA==";

/** Shared fake-host half of the chunked Save As protocol for every route's bridge. */
const MEDIA_SAVE_STUB = `
  const mediaSaves = new Map();
  function handleMediaSave(msg) {
    if (msg.type === 'mediaSave') {
      const request = msg.content || {};
      const entry = {
        requestId: request.requestId,
        fileName: request.fileName,
        totalBytes: request.totalBytes,
        chunkCount: request.chunkCount,
        chunks: 0,
        base64Length: 0,
      };
      window.__mediaSaveRequests = window.__mediaSaveRequests || [];
      window.__mediaSaveRequests.push(entry);
      mediaSaves.set(request.requestId, entry);
      return true;
    }
    if (msg.type === 'mediaSaveChunk') {
      const chunk = msg.content || {};
      const entry = mediaSaves.get(chunk.requestId);
      if (!entry) return true;
      entry.chunks += 1;
      entry.base64Length += String(chunk.base64 || '').length;
      if (entry.chunks >= entry.chunkCount) {
        mediaSaves.delete(chunk.requestId);
        window.postMessage({
          type: 'mediaSaveResult',
          content: { requestId: chunk.requestId, saved: false, cancelled: true },
        }, '*');
      }
      return true;
    }
    return false;
  }
`;

/**
 * The policy this harness enforces must be the policy the extension ships, or the negative
 * verification is theatre: editing `src/common/webviewCsp.ts` has to change this run.
 *
 * `scripts/ui-verify/` is plain `.mjs` executed by Node, and the real builder is TypeScript,
 * so bundle it once at startup rather than keeping a second copy of the directive list here.
 * It used to be a copy — which meant "remove 'unsafe-inline' and the suite turns red" was
 * only ever true by accident.
 */
const shellHelpers = mkdtempSync(join(tmpdir(), "ovp-webview-shell-"));
await build({
  entryPoints: [
    join(repoRoot, "src", "common", "webviewCsp.ts"),
    join(repoRoot, "src", "common", "webviewBase.ts"),
  ],
  outdir: shellHelpers,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { buildWebviewCsp } = await import(pathToFileURL(join(shellHelpers, "webviewCsp.mjs")).href);
const { applyWebviewBase } = await import(
  pathToFileURL(join(shellHelpers, "webviewBase.mjs")).href
);
await rmSync(shellHelpers, { recursive: true, force: true });

// The parquet search now runs in the host; the fake host answers it from the same service.
const searchHostDir = mkdtempSync(join(tmpdir(), "ovp-search-host-"));
await build({
  entryPoints: [join(repoRoot, "scripts", "ui-verify", "parquet-search-host.ts")],
  outdir: searchHostDir,
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "node",
  tsconfig: join(repoRoot, "tsconfig.json"),
  logLevel: "silent",
});
const { searchFixture, filterFixture, profileFixture, columnScanFixture, emptySharesFixture } =
  await import(pathToFileURL(join(searchHostDir, "parquet-search-host.mjs")).href);
await rmSync(searchHostDir, { recursive: true, force: true });

const MIME = {
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".html": "text/html",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
};

const DARK = `:root{
--vscode-editor-background:#1f1f1f;--vscode-foreground:#cccccc;
--vscode-editorGroupHeader-tabsBackground:#181818;--vscode-panel-border:#2b2b2b;--vscode-widget-border:#313131;
--vscode-list-hoverBackground:#2a2d2e;--vscode-list-activeSelectionBackground:#04395e;--vscode-list-activeSelectionForeground:#ffffff;
--vscode-descriptionForeground:#9d9d9d;--vscode-errorForeground:#f85149;--vscode-editorWarning-foreground:#cca700;
--vscode-input-background:#313131;--vscode-input-foreground:#cccccc;--vscode-input-border:#3c3c3c;
--vscode-button-background:#0078d4;--vscode-button-foreground:#ffffff;--vscode-button-hoverBackground:#026ec1;
--vscode-charts-blue:#3794ff;--vscode-charts-green:#89d185;--vscode-charts-red:#f14c4c;--vscode-charts-orange:#d18616;
--vscode-charts-purple:#b180d7;--vscode-charts-teal:#4db6ac;--vscode-charts-yellow:#cca700;
--vscode-symbolIcon-propertyForeground:#cccccc;--vscode-editor-font-family:Consolas,monospace;--vscode-editor-font-size:13px;
--vscode-font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;--vscode-font-size:13px;
--vscode-scrollbarSlider-background:rgba(121,121,121,0.4);--vscode-textLink-foreground:#4daafc;
--vscode-editorWidget-background:#202020;--vscode-sideBar-background:#181818;
--vscode-focusBorder:#0078d4;--vscode-textCodeBlock-background:#2b2b2b;
--vscode-gitDecoration-modifiedResourceForeground:#e2c08d;--vscode-disabledForeground:#8a8a8a;
}
body{background:#1f1f1f;color:#cccccc}`;

const LIGHT = `:root{
--vscode-editor-background:#ffffff;--vscode-foreground:#3b3b3b;
--vscode-editorGroupHeader-tabsBackground:#f8f8f8;--vscode-panel-border:#e5e5e5;--vscode-widget-border:#e5e5e5;
--vscode-list-hoverBackground:#f2f2f2;--vscode-list-activeSelectionBackground:#0060c0;--vscode-list-activeSelectionForeground:#ffffff;
--vscode-descriptionForeground:#717171;--vscode-errorForeground:#e51400;--vscode-editorWarning-foreground:#bf8803;
--vscode-input-background:#ffffff;--vscode-input-foreground:#3b3b3b;--vscode-input-border:#cecece;
--vscode-button-background:#005fb8;--vscode-button-foreground:#ffffff;--vscode-button-hoverBackground:#0258a8;
--vscode-charts-blue:#1a85ff;--vscode-charts-green:#388a34;--vscode-charts-red:#e51400;--vscode-charts-orange:#d18616;
--vscode-charts-purple:#652d90;--vscode-charts-teal:#008a7a;--vscode-charts-yellow:#bf8803;
--vscode-symbolIcon-propertyForeground:#0451a5;--vscode-editor-font-family:Consolas,monospace;--vscode-editor-font-size:13px;
--vscode-font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;--vscode-font-size:13px;
--vscode-textLink-foreground:#006ab1;--vscode-editorWidget-background:#ffffff;--vscode-sideBar-background:#f8f8f8;
--vscode-focusBorder:#005fb8;--vscode-textCodeBlock-background:#f2f2f2;
--vscode-gitDecoration-modifiedResourceForeground:#bf8803;--vscode-disabledForeground:#8a8a8a;
}
body{background:#ffffff;color:#3b3b3b}`;

/** Heterogeneous JSONL: objects, arrays, nesting, null, invalid, empty, too-large, wrap, big. */
function jsonlFixtures() {
  const longMessage =
    "这是一条很长的日志消息，用来验证换行渲染是否正常工作。".repeat(6) +
    " tail-marker-abcdefghijklmnopqrstuvwxyz";
  const sample = [
    { id: 1, user: { name: "alpha", tags: ["a", "b"], active: true }, score: 9.5, note: null },
    { id: 2, events: [{ type: "click", ts: "2026-11-05T10:00:00Z" }], ok: true },
    null,
    null,
    {
      id: 5,
      nested: { a: { b: { c: { d: 1 } } } },
      msg: "a rather long string value that should be truncated in the directory preview because it does not fit",
    },
    { ts: "2026-11-05T09:59:00Z", level: "INFO", msg: "processed 1200 rows" },
    { name: "delta", payload: [1, 2, 3, 4, 5] },
    { _id: "abc123", value: 42 },
    {
      id: 9,
      list: [
        [1, 2],
        [3, 4],
      ],
      map: { k1: "v1", k2: "v2" },
    },
    { id: 10, flag: false, empty: "", zero: 0 },
    null,
    { id: 12, unicode: "中文测试 🎉" },
    {
      id: 11,
      level: "WARN",
      message: longMessage,
      context: { service: "ingest", attempt: 3, latencyMs: 1284.5 },
    },
  ];
  const bigEntry = { longValue: `L${"o".repeat(4997)}ng` };
  for (let i = 0; i < 2500; i++) bigEntry[`key_${i}`] = `value-${i}`;
  sample.push(bigEntry);
  // A scalar root has no tree row to select; the value panel has to open without one.
  sample.push(`scalar root ${"s".repeat(300)}`);
  // A >500-node entry that is still small enough to wrap: the regression this guards is the
  // 500-node threshold sending every transcript-shaped entry to the single-line virtual list.
  const denseDescription = "A long tool description. ".repeat(20) + "tail-marker-heavy";
  sample.push({
    name: "dense",
    tools: Array.from({ length: 14 }, (_, i) => ({
      name: `tool_${i}`,
      description: i === 1 ? denseDescription : `Short description ${i}`,
      parameters: {
        type: "object",
        properties: { input: { type: "string" } },
        required: ["input"],
      },
    })),
    messages: Array.from({ length: 80 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: [{ type: "text", text: `message ${i} ` + "x".repeat(20) }],
      meta: { index: i, ok: true },
    })),
    note: "a heavy but wrap-eligible entry",
  });
  // 4×4 PNG (178 bytes): valid inline data URL, a broken PNG data URL, and a remote URL
  // that must stay plain text (no network/CSP relaxation).
  const tinyPng = TINY_PNG;
  sample.push({
    id: 17,
    image_url: { url: tinyPng, width: 4, height: 4 },
    broken_image: "data:image/png;base64,AAAA",
    remote_image: "https://example.com/picture.jpg",
  });

  return sample.map((value, index) => {
    if (index === 2) {
      return {
        index,
        kind: "invalid",
        raw: '{"id":3, broken',
        text: '{"id":3, broken',
        size: 15,
        textChars: 15,
        textTruncated: false,
        error: "Unexpected token b in JSON at position 9",
      };
    }
    if (index === 3) {
      return {
        index,
        kind: "empty",
        raw: "",
        text: "",
        size: 0,
        textChars: 0,
        textTruncated: false,
      };
    }
    if (index === 10) {
      // Above the 8 MB parse cap, so this payload is one the host can actually emit. Its
      // text is the 1,000,000-character prefix the host ships for a too-large line.
      const prefix = '{"blob":"';
      const text = `${prefix}${"A".repeat(1_000_000 - prefix.length - 2)}"}`;
      return {
        index,
        kind: "too-large",
        raw: `${text.slice(0, 399)}…`,
        text,
        size: 9 * 1024 * 1024,
        textChars: 9 * 1024 * 1024,
        textTruncated: true,
      };
    }
    const text = JSON.stringify(value);
    const label =
      value && typeof value === "object"
        ? (value.id ?? value._id ?? value.name ?? value.ts)
        : undefined;
    return {
      index,
      kind: "value",
      raw: text.length <= 120 ? text : `${text.slice(0, 120)}…`,
      text,
      size: text.length,
      textChars: text.length,
      textTruncated: false,
      label: label === undefined ? undefined : String(label),
      value,
    };
  });
}

/** `?nested=1`: the transcript shape that exposed the lazy-array bug — depth 3 array of objects. */
function nestedFixtures() {
  const value = {
    inline_image: TINY_PNG,
    id: "nested",
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: {
              url: "media://sat_vqa_lt_7p5k.tar/00159978.0.jpg",
              width: 512,
              height: 512,
            },
          },
          { type: "text", text: "Which object is closer to the camera?" },
        ],
        group_mask_flag: true,
      },
      { role: "assistant", content: "soft fleecelined dog bed", group_mask_flag: false },
    ],
  };
  const text = JSON.stringify(value);
  return [
    {
      index: 0,
      kind: "value",
      raw: text.length <= 120 ? text : `${text.slice(0, 120)}…`,
      text,
      size: text.length,
      textChars: text.length,
      textTruncated: false,
      label: "nested",
      key: "nested",
      value,
    },
  ];
}

/** `?edge=1`: shapes the expansion invariant has to survive — wide, empty, deep arrays/objects. */
function edgeFixtures() {
  const values = [
    {
      meta: {
        items: Array.from({ length: 260 }, (_, index) => ({ index, label: `row ${index}` })),
      },
    },
    { a: { b: { emptyArray: [], emptyObject: {} } } },
    { deep: { l1: { l2: { l3: { l4: "bottom" } } } } },
    { outer: { mid: { deep: { long: `${"a".repeat(180)}-needle-marker` } } } },
  ];
  return values.map((value, index) => {
    const text = JSON.stringify(value);
    return {
      index,
      kind: "value",
      raw: text.length <= 120 ? text : `${text.slice(0, 120)}…`,
      text,
      size: text.length,
      textChars: text.length,
      textTruncated: false,
      label: `edge-${index}`,
      value,
    };
  });
}

/** `?many=N`: N identical-shaped directory rows, for scroll/reachability scenarios. */
function manyFixtures(count) {
  return Array.from({ length: count }, (_, index) => {
    const text = `{"id":${index}}`;
    return {
      index,
      kind: "value",
      raw: text,
      text,
      size: text.length,
      textChars: text.length,
      textTruncated: false,
      label: String(index),
      value: { id: index },
    };
  });
}

/** `?wide=N`: one entry with N groups of 100 keys, for the expand-all confirmation path. */
function wideFixtures(groups) {
  const value = {};
  for (let group = 0; group < groups; group++) {
    const children = {};
    for (let index = 0; index < 100; index++) children[`key_${index}`] = `${group}-${index}`;
    value[`group_${group}`] = children;
  }
  const text = JSON.stringify(value);
  return [
    {
      index: 0,
      kind: "value",
      raw: `${text.slice(0, 120)}…`,
      text,
      size: text.length,
      textChars: text.length,
      textTruncated: false,
      value,
    },
  ];
}

function jsonlStub(fixtures, limit = 0, indexing = false) {
  const summaries = fixtures.map(({ index, kind, raw, size, label, error }) => ({
    index,
    kind,
    raw,
    size,
    label,
    error,
  }));
  return `<script>
(function () {
  ${MEDIA_SAVE_STUB}
  const summaries = ${JSON.stringify(summaries)};
  const fixtures = ${JSON.stringify(fixtures)};
  const byteSize = summaries.reduce(function (total, s) { return total + (s.size || 0) + 1; }, 0);
  const cancelled = new Set();
  const api = {
    postMessage(msg) {
      if (!msg) return;
      if (handleMediaSave(msg)) return;
      if (msg.type === 'init') {
        const requestId = msg.content && msg.content.requestId;
        if (${JSON.stringify(indexing)}) {
          // Simulate indexing with progress updates
          const steps = [20, 40, 60, 80, 99];
          const sendProgress = function(i) {
            if (i >= steps.length) {
              setTimeout(function() {
                window.postMessage({ type: 'jsonlInfo', content: { fileName: 'events.jsonl', cacheId: 'demo:file', lineCount: summaries.length, byteSize: byteSize, requestId: requestId } }, '*');
              }, 60);
              return;
            }
            setTimeout(function() {
              window.postMessage({ type: 'jsonlIndexProgress', content: { requestId: requestId, loaded: Math.floor(byteSize * steps[i] / 100), total: byteSize } }, '*');
              sendProgress(i + 1);
            }, 80);
          };
          sendProgress(0);
        } else {
          setTimeout(function () {
            window.postMessage({ type: 'jsonlInfo', content: { fileName: 'events.jsonl', cacheId: 'demo:file', lineCount: summaries.length, byteSize: byteSize, requestId: requestId } }, '*');
          }, 60);
        }
      }
      if (msg.type === 'jsonlIndex') {
        const requestId = msg.content.requestId;
        const start = msg.content.start, end = msg.content.end;
        // ?limit=N simulates a host byte budget that returns far fewer rows than asked;
        // the directory then has to fill a short pane and offer its own "load more" row.
        const stop = ${JSON.stringify(limit)} > 0 ? Math.min(end, start + ${JSON.stringify(limit)}) : end;
        setTimeout(function () {
          window.postMessage({ type: 'jsonlEntries', content: { requestId, start, entries: summaries.slice(start, stop) } }, '*');
        }, 60);
      }
      if (msg.type === 'jsonlSearchCancel') {
        cancelled.add(msg.content.requestId);
      }
      if (msg.type === 'jsonlSearch') {
        const requestId = msg.content.requestId;
        const q = String(msg.content.query || '').toLowerCase();
        // Mirrors the host's classifyHit (src/service/jsonlDocument.ts): the harness reimplements
        // the search, so the key/value badge has to be derived here too, from the same rule.
        function hitKind(text, needle) {
          var value;
          try { value = JSON.parse(text); } catch (error) { return undefined; }
          var stack = [value], visited = 0, inKey = false, inValue = false;
          while (stack.length > 0 && visited < 20000 && !(inKey && inValue)) {
            var node = stack.pop();
            visited++;
            if (Array.isArray(node)) { node.forEach(function (item) { stack.push(item); }); continue; }
            if (node !== null && typeof node === 'object') {
              Object.keys(node).forEach(function (key) {
                if (key.toLowerCase().indexOf(needle) >= 0) inKey = true;
                stack.push(node[key]);
              });
              continue;
            }
            if (node !== null && node !== undefined && String(node).toLowerCase().indexOf(needle) >= 0) inValue = true;
          }
          if (inKey && inValue) return 'both';
          if (inKey) return 'key';
          if (inValue) return 'value';
          return undefined;
        }
        // The host searches the whole line; the directory only sees the 120-character summary,
        // so match and snippet against the fixture's full text.
        const matched = fixtures.filter(function (f) { return (f.text || f.raw || '').toLowerCase().indexOf(q) >= 0; }).map(function (f) {
          const text = f.text || f.raw || '';
          const summary = summaries.filter(function (s) { return s.index === f.index; })[0] || {};
          const at = text.toLowerCase().indexOf(q);
          const snippet = at < 0 ? undefined : (at > 24 ? '…' : '') + text.slice(Math.max(0, at - 24), at + q.length + 24) + (at + q.length + 24 < text.length ? '…' : '');
          return Object.assign({}, summary, { snippet: snippet, hit: f.kind === 'value' ? hitKind(text, q) : undefined });
        });
        // Two batches over a real cursor: the first covers the first half of the lines and the
        // second the rest. scanned/total are line counts and matches is cumulative, as in
        // JsonlAdapter — an entry never appears before the cursor that reached it.
        const midpoint = Math.floor(summaries.length / 2);
        const head = matched.filter(function (entry) { return entry.index < midpoint; });
        const tail = matched.filter(function (entry) { return entry.index >= midpoint; });
        setTimeout(function () {
          if (cancelled.has(requestId)) return;
          window.postMessage({ type: 'jsonlSearchBatch', content: { requestId: requestId, query: q, entries: head, scanned: midpoint, total: summaries.length, matches: head.length, done: false, capped: false } }, '*');
        }, 80);
        setTimeout(function () {
          if (cancelled.has(requestId)) return;
          window.postMessage({ type: 'jsonlSearchBatch', content: { requestId: requestId, query: q, entries: tail, scanned: summaries.length, total: summaries.length, matches: matched.length, done: true, capped: false } }, '*');
        }, 200);
      }
      if (msg.type === 'jsonlEntry') {
        const requestId = msg.content.requestId;
        const index = msg.content.index;
        setTimeout(function () {
          window.postMessage({ type: 'jsonlEntryData', content: { requestId, index, entry: fixtures[index] ?? null } }, '*');
        }, 60);
      }
    },
    getState() { return undefined; },
    setState() {},
  };
  window.acquireVsCodeApi = function () { return api; };
})();
</script>`;
}

function jsonPreviewFixtures(count = 5) {
  const seeded = [
    { id: "alpha", name: "Alpha", description: "first record" },
    {
      id: "beta",
      name: "Beta",
      description: "second record with a longer value that must wrap in the value panel",
    },
    { id: "gamma", name: "Gamma", nested: { level: 2, enabled: true } },
    {
      id: "delta",
      name: "Delta",
      tools: [
        { name: "search", input: { q: "alpha" } },
        { name: "read", input: { path: "/tmp/alpha.txt" } },
      ],
    },
    { id: "epsilon", name: "Epsilon", description: "x".repeat(517) + "-tail-marker" },
  ];
  const values = seeded.slice(0, Math.min(seeded.length, count));
  for (let index = values.length; index < count; index++) {
    values.push({ id: `id-${index}`, name: `Record ${index}` });
  }
  return values.map((value, index) => {
    const raw = JSON.stringify(value);
    return {
      index,
      kind: "value",
      raw: raw.length <= 120 ? raw : `${raw.slice(0, 120)}…`,
      text: raw,
      textChars: raw.length,
      size: raw.length,
      textTruncated: false,
      key: value.id ?? value.name,
      value,
    };
  });
}

/**
 * JSON preview stub. `mode` selects array / object / invalid / too-large / empty; the array
 * mode speaks the same five messages as the real panel, including a two-batch search.
 */
function jsonStub(mode = "array", count = 5, fromBuffer = false, nested = false) {
  const fixtures = nested ? nestedFixtures() : jsonPreviewFixtures(count);
  const summaries = fixtures.map((entry) => ({
    index: entry.index,
    kind: entry.kind,
    size: entry.size,
    raw: entry.raw,
    label: entry.key,
  }));
  // The fixture is `records.json`: one JSON array whose elements are the fixture records. The
  // search protocol measures characters in this text (`scanned`/`total`), and `byteSize` is the
  // whole document, not the sum of the truncated 120-character display summaries.
  const texts = fixtures.map((entry) => entry.text || entry.raw || "");
  const documentText = `[${texts.join(",")}]`;
  const byteSize = Buffer.byteLength(documentText, "utf8");
  const documentChars = documentText.length;
  let cursor = 1; // the opening "["
  const recordEnds = texts.map((text) => {
    cursor += text.length;
    const end = cursor;
    cursor += 1; // "," before the next record or the closing "]"
    return end;
  });
  const objectValue = {
    service: "demo",
    endpoints: [
      { path: "/a", method: "GET" },
      { path: "/b", method: "POST" },
    ],
    meta: { version: 1 },
  };
  const objectRaw = JSON.stringify(objectValue);
  const entry = {
    index: 0,
    kind: "value",
    raw: objectRaw.length <= 120 ? objectRaw : `${objectRaw.slice(0, 120)}…`,
    text: "",
    textChars: objectRaw.length,
    size: objectRaw.length,
    textTruncated: false,
    value: objectValue,
  };
  return `<script>
(function () {
  ${MEDIA_SAVE_STUB}
  const fixtures = ${JSON.stringify(fixtures)};
  const summaries = ${JSON.stringify(summaries)};
  const mode = ${JSON.stringify(mode)};
  const count = ${JSON.stringify(count)};
  const byteSize = ${JSON.stringify(byteSize)};
  const documentChars = ${JSON.stringify(documentChars)};
  const recordEnds = ${JSON.stringify(recordEnds)};
  const rootEntry = ${JSON.stringify(entry)};
  const fromBuffer = ${JSON.stringify(fromBuffer)};
  const cancelled = new Set();

  function post(type, content) {
    window.postMessage({ type: type, content: content }, '*');
  }

  function info() {
    if (mode === 'object') {
      post('jsonInfo', { fileName: 'records.json', cacheId: 'demo:json-object', byteSize: rootEntry.size, rootKind: 'object', recordCount: 0, fromBuffer: fromBuffer });
      setTimeout(function () { post('jsonRoot', { entry: rootEntry }); }, 20);
      return;
    }
    if (mode === 'invalid') {
      post('jsonInfo', { fileName: 'records.json', cacheId: 'demo:json-invalid', byteSize: 40, rootKind: 'invalid', recordCount: 0, fromBuffer: false, error: { message: 'Unexpected token } in JSON', line: 3, column: 7 } });
      return;
    }
    if (mode === 'too-large') {
      post('jsonInfo', { fileName: 'records.json', cacheId: 'demo:json-too-large', byteSize: 120 * 1024 * 1024, rootKind: 'too-large', recordCount: 0, fromBuffer: false });
      return;
    }
    if (mode === 'empty') {
      post('jsonInfo', { fileName: 'records.json', cacheId: 'demo:json-empty', byteSize: 2, rootKind: 'array', recordCount: 0, fromBuffer: false });
      return;
    }
    post('jsonInfo', { fileName: 'records.json', cacheId: 'demo:json', byteSize: byteSize, rootKind: 'array', recordCount: fixtures.length, fromBuffer: fromBuffer });
  }

  const api = {
    postMessage(msg) {
      if (!msg) return;
      if (handleMediaSave(msg)) return;
      if (msg.type === 'init') {
        setTimeout(info, 60);
      }
      if (msg.type === 'jsonReload') {
        setTimeout(info, 30);
      }
      if (msg.type === 'jsonRecords') {
        const requestId = msg.content.requestId;
        const start = Math.max(0, msg.content.start);
        const end = Math.min(fixtures.length, msg.content.end);
        setTimeout(function () {
          post('jsonRecordsData', { requestId: requestId, records: summaries.slice(start, end) });
        }, 40);
      }
      if (msg.type === 'jsonRecord') {
        const requestId = msg.content.requestId;
        const index = msg.content.index;
        setTimeout(function () {
          post('jsonRecordData', { requestId: requestId, index: index, entry: fixtures[index] ?? null });
        }, 40);
      }
      if (msg.type === 'jsonSearchCancel') {
        cancelled.add(msg.content.requestId);
      }
      if (msg.type === 'jsonSearch') {
        const requestId = msg.content.requestId;
        const query = String(msg.content.query || '');
        const needle = query.trim().toLowerCase();
        // Mirrors JsonArrayAdapter.search: every occurrence in the full record text counts
        // (not just whether the summary matches), matches is the cumulative occurrence total
        // across flushed batches, and scanned/total are character offsets in the document.
        function scanRecord(entry) {
          const text = entry.text || entry.raw || '';
          const folded = text.toLowerCase();
          let cursor = 0, count = 0, first = -1;
          while (needle && cursor <= folded.length - needle.length) {
            const at = folded.indexOf(needle, cursor);
            if (at < 0) break;
            if (first < 0) first = at;
            count += 1;
            cursor = Math.max(at + needle.length, at + 1);
          }
          return { count: count, first: first };
        }
        const matched = [];
        fixtures.forEach(function (entry) {
          if (!needle) return;
          const found = scanRecord(entry);
          if (found.count === 0) return;
          const raw = entry.text || entry.raw || '';
          const at = found.first;
          const snippet = (at > 50 ? '…' : '') + raw.slice(Math.max(0, at - 50), at + needle.length + 150) + (at + needle.length + 150 < raw.length ? '…' : '');
          matched.push({ index: entry.index, count: found.count, snippet: snippet.slice(0, 200) });
        });
        const totalMatches = matched.reduce(function (sum, record) { return sum + record.count; }, 0);
        function sendBatch(records, scanned, matches, done) {
          post('jsonSearchBatch', { requestId: requestId, query: query, records: records, scanned: scanned, total: documentChars, matches: matches, done: done, capped: false });
        }
        if (matched.length === 0) {
          setTimeout(function () {
            if (cancelled.has(requestId)) return;
            sendBatch([], documentChars, 0, true);
          }, 80);
        } else {
          const half = Math.ceil(matched.length / 2);
          const head = matched.slice(0, half);
          const tail = matched.slice(half);
          const headMatches = head.reduce(function (sum, record) { return sum + record.count; }, 0);
          const headScanned = recordEnds[head[head.length - 1].index] ?? documentChars;
          setTimeout(function () {
            if (cancelled.has(requestId)) return;
            sendBatch(head, headScanned, headMatches, false);
          }, 80);
          setTimeout(function () {
            if (cancelled.has(requestId)) return;
            sendBatch(tail, documentChars, totalMatches, true);
          }, 180);
        }
      }
      if (msg.type === 'jsonOpenText') {
        window.__jsonOpenText = true;
      }
    },
    getState() { return undefined; },
    setState() {},
  };

  window.acquireVsCodeApi = function () { return api; };
})();
</script>`;
}
function parquetStub(fixtures) {
  // A virtual document arrives inline; the host sends it base64-encoded because a `number[]`
  // costs 5-8x the file on the JSON bridge. `?inline=1` exercises that decode path.
  const inlineBase64 = readFileSync(fixtures.mixed).toString("base64");
  return `<script>
(function () {
  ${MEDIA_SAVE_STUB}
  window.__openExternalCalls = [];
      const searches = new Map();
      const filterScans = new Map();
  const api = {
    postMessage(msg) {
      if (!msg) return;
      if (handleMediaSave(msg)) return;
      if (msg.type === 'openExternal') {
        window.__openExternalCalls.push(String(msg.content));
        return;
      }
      const params = new URLSearchParams(location.search);
      const currentFile = params.get('big') === '1' ? '/big.parquet'
        : params.get('mixed') === '1' ? '/mixed.parquet'
        : params.get('nested') === '1' ? '/nested.parquet'
        : params.get('empty') === '1' ? '/empty.parquet'
        : params.get('stats') === '1' ? '/stats.parquet'
        : params.get('types') === '1' ? '/types.parquet'
        : params.get('preview') === '1' ? '/preview.parquet'
        : params.get('wide') === '1' ? '/wide.parquet'
        : params.get('media') === '1' ? '/media.parquet'
        : params.get('markdown') === '1' ? '/markdown.parquet'
        : params.get('bad') === '1' ? '/bad.parquet'
        : '/sample.parquet';
      if (msg.type === 'parquetSearch') {
        const requestId = msg.content && msg.content.requestId;
        const controller = new AbortController();
        searches.set(requestId, controller);
        fetch('/host/parquet-search', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            path: currentFile,
            query: String(msg.content && msg.content.query),
            columns: msg.content && msg.content.columns,
          }),
          signal: controller.signal,
        })
          .then(function (reply) { return reply.json(); })
          .then(function (data) {
            if (!searches.has(requestId)) return;
            searches.delete(requestId);
            window.postMessage({ type: 'parquetSearchData', content: Object.assign({ requestId: requestId }, data) }, '*');
          })
          .catch(function (error) {
            if (!searches.has(requestId)) return;
            searches.delete(requestId);
            if (String(error && error.name) === 'AbortError') return;
            window.postMessage({ type: 'parquetSearchData', content: { requestId: requestId, rows: null, columns: [], rowCount: 0, capped: false, cancelled: false, scanned: 0, error: String(error) } }, '*');
          });
        return;
      }
      if (msg.type === 'parquetSearchCancel') {
        const requestId = msg.content && msg.content.requestId;
        const controller = searches.get(requestId);
        if (controller) {
          controller.abort();
          searches.delete(requestId);
        }
        return;
      }
      if (msg.type === 'parquetFilter') {
        const requestId = msg.content && msg.content.requestId;
        const controller = new AbortController();
        filterScans.set(requestId, controller);
        fetch('/host/parquet-filter', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            path: currentFile,
            filters: msg.content && msg.content.filters,
          }),
          signal: controller.signal,
        })
          .then(function (reply) { return reply.json(); })
          .then(function (data) {
            if (!filterScans.has(requestId)) return;
            filterScans.delete(requestId);
            window.postMessage({ type: 'parquetFilterData', content: Object.assign({ requestId: requestId }, data) }, '*');
          })
          .catch(function (error) {
            if (!filterScans.has(requestId)) return;
            filterScans.delete(requestId);
            if (String(error && error.name) === 'AbortError') return;
            window.postMessage({ type: 'parquetFilterData', content: { requestId: requestId, rows: null, rowCount: 0, capped: false, cancelled: false, scanned: 0, error: String(error) } }, '*');
          });
        return;
      }
      if (msg.type === 'parquetFilterCancel') {
        const requestId = msg.content && msg.content.requestId;
        const controller = filterScans.get(requestId);
        if (controller) {
          controller.abort();
          filterScans.delete(requestId);
        }
        return;
      }
      if (msg.type === 'parquetEmptyShareScan') {
        if (params.get('profile') !== '1') return;
        const requestId = msg.content && msg.content.requestId;
        const names = Array.isArray(msg.content && msg.content.names) ? msg.content.names : [];
        // Same service as the host, over the served fixture's bytes: the shares are a real
        // projection of the file, not constants keyed by fixture name.
        fetch('/host/parquet-empty-share', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: currentFile, names: names }),
        })
          .then(function (reply) { return reply.json(); })
          .then(function (data) {
            if (Array.isArray(data.shares)) {
              let scanned = 0, total = 0;
              data.shares.forEach(function (share) { scanned += share.scanned; total += share.rowCount; });
              window.postMessage({ type: 'parquetEmptyShareScanProgress', content: { requestId: requestId, scanned: scanned, total: total } }, '*');
            }
            window.postMessage({ type: 'parquetEmptyShareScanData', content: Object.assign({ requestId: requestId }, data) }, '*');
          })
          .catch(function (error) {
            window.postMessage({ type: 'parquetEmptyShareScanData', content: { requestId: requestId, shares: null, error: String(error) } }, '*');
          });
        return;
      }
      if (msg.type === 'parquetColumnScan') {
        if (params.get('profile') !== '1') return;
        const requestId = msg.content && msg.content.requestId;
        const name = String(msg.content && msg.content.name);
        fetch('/host/parquet-column-scan', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: currentFile, name: name }),
        })
          .then(function (reply) { return reply.json(); })
          .then(function (data) {
            window.postMessage({ type: 'parquetColumnScanData', content: Object.assign({ requestId: requestId }, data) }, '*');
          })
          .catch(function (error) {
            window.postMessage({ type: 'parquetColumnScanData', content: { requestId: requestId, scan: null, error: String(error) } }, '*');
          });
        return;
      }
      if (msg.type === 'parquetProfile') {
        if (params.get('profile') !== '1') return;
        const requestId = msg.content && msg.content.requestId;
        fetch('/host/parquet-profile', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ path: currentFile }),
        })
          .then(function (reply) { return reply.json(); })
          .then(function (data) {
            window.postMessage({ type: 'parquetProfileData', content: Object.assign({ requestId: requestId }, data) }, '*');
          })
          .catch(function (error) {
            window.postMessage({ type: 'parquetProfileData', content: { requestId: requestId, profile: null, error: String(error) } }, '*');
          });
        return;
      }
      const guard = params.get('guard') === '1';
      // "Open anyway" for a gated virtual document: the host reads it and sends it inline.
      if (guard && msg.type === 'openForce') {
        setTimeout(function () {
          window.postMessage({ type: 'open', content: { path: '', fileName: 'big-virtual.parquet', documentCacheId: 'demo-guard', size: 80 * 1024 * 1024, bufferBase64: ${JSON.stringify(inlineBase64)} } }, '*');
        }, 40);
        return;
      }
      if (msg.type !== 'init') return;
      const file = params.get('big') === '1' ? '/big.parquet'
        : params.get('mixed') === '1' ? '/mixed.parquet'
        : params.get('nested') === '1' ? '/nested.parquet'
        : params.get('empty') === '1' ? '/empty.parquet'
        : params.get('stats') === '1' ? '/stats.parquet'
        : params.get('types') === '1' ? '/types.parquet'
        : params.get('preview') === '1' ? '/preview.parquet'
        : params.get('wide') === '1' ? '/wide.parquet'
        : params.get('media') === '1' ? '/media.parquet'
        : params.get('markdown') === '1' ? '/markdown.parquet'
        : params.get('bad') === '1' ? '/bad.parquet'
        : '/sample.parquet';
      const suffix = params.get('range') === 'off' ? '?range=off' : '';
      const inline = params.get('inline') === '1';
      const clearCache = params.get('clearCache') === '1';
      const payload = inline
        ? { path: '', fileName: 'inline-mixed.parquet', documentCacheId: 'demo-inline', bufferBase64: ${JSON.stringify(inlineBase64)}, clearCache }
        : { path: file + suffix, fileName: 'parquet-sample', documentCacheId: 'demo:' + file, size: 12345, mtimeMs: Number(params.get('mtime') ?? 1), clearCache };
      if (guard) {
        setTimeout(function () {
          window.postMessage({ type: 'open', content: { path: '', fileName: 'big-virtual.parquet', documentCacheId: 'demo-guard', size: 80 * 1024 * 1024, tooLarge: true } }, '*');
        }, 80);
        return;
      }
      setTimeout(function () {
        window.postMessage({ type: 'open', content: payload }, '*');
      }, 80);
    },
    getState() { return undefined; },
    setState() {},
  };
  window.acquireVsCodeApi = function () { return api; };
})();
</script>`;
}

function serveParquet(req, res, file, stats, supportRange) {
  if (!file || !existsSync(file)) {
    res.writeHead(404).end("missing fixture");
    return;
  }
  const range = req.headers.range;
  if (supportRange && range) {
    const match = /bytes=(\d+)-(\d*)/.exec(String(range));
    if (match) {
      // Read only the requested byte interval. Reading the whole fixture per range made the
      // harness O(file size) per page for large fixtures (an 882 MB preview file took 14+ s
      // just to serve page 1 in 8 requests, masking the viewer's real behaviour).
      const size = statSync(file).size;
      const start = Number(match[1]);
      const end = Math.min(size - 1, match[2] ? Number(match[2]) : size - 1);
      const length = Math.max(0, end - start + 1);
      const chunk = Buffer.allocUnsafe(length);
      if (length > 0) {
        const fd = openSync(file, "r");
        try {
          readSync(fd, chunk, 0, length, start);
        } finally {
          closeSync(fd);
        }
      }
      stats.ranged++;
      res.writeHead(206, {
        "content-type": "application/octet-stream",
        "content-range": `bytes ${start}-${end}/${size}`,
        "accept-ranges": "bytes",
        "content-length": chunk.length,
      });
      res.end(chunk);
      return;
    }
  }
  const data = readFileSync(file);
  stats.full++;
  res.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": data.length,
    "Cross-Origin-Resource-Policy": "cross-origin",
    ...(supportRange ? { "accept-ranges": "bytes" } : {}),
  });
  res.end(data);
}

/**
 * Smoke bridge for the upstream viewers: answer `init` with an empty file so the view
 * mounts. It is not a rendering test — it catches import-time and mount-time crashes
 * introduced by fork-wide changes (entry, provider, shared utils).
 */
function smokeStub(route) {
  const name =
    {
      word: "smoke.docx",
      ppt: "smoke.pptx",
      pdf: "smoke.pdf",
      archive: "smoke.zip",
      image: "smoke.png",
      html: "smoke.html",
      font: "smoke.ttf",
    }[route] ?? "smoke.bin";
  return `<script>
(function () {
  const api = {
    postMessage(msg) {
      if (!msg || msg.type !== 'init') return;
      setTimeout(function () {
        const content = ${JSON.stringify(name)} === 'smoke.ttf'
          ? { fileName: 'smoke.ttf', path: '/codicon.ttf', readOnly: true }
          : ${JSON.stringify(name)} === 'smoke.docx'
            ? { fileName: 'smoke.docx', path: '/smoke.docx', readOnly: true }
            : { fileName: ${JSON.stringify(name)}, path: '/${name}', buffer: [], content: '', readOnly: true };
        window.postMessage({ type: 'open', content: content }, '*');
      }, 60);
    },
    getState() { return undefined; },
    setState() {},
  };
  window.acquireVsCodeApi = function () { return api; };
})();
</script>`;
}

/**
 * Bridge for the comparison panel (ADR-0021): answer `compareReload` with a canned diff.
 *
 * `?case=` picks the finding — same schema, a column added/removed, a type change, a side that
 * cannot be read, a row-count move, or exact footer statistics that differ by one/999 nulls.
 * The payloads are computed host-side because the panel's job is to render a diff someone else
 * computed; a browser-side fixture would let the shape drift away from `ParquetCompare` without
 * any test noticing.
 */
function compareStub(mode) {
  const column = (name, type, nullRatio, min, max) => ({
    name,
    type,
    state: "available",
    groupsWithStatistics: 10,
    nullCount: Math.round(nullRatio * 1_000_000),
    nullRatio,
    min,
    max,
  });
  const side = (fileName, rowCount) => ({
    fileName,
    rowCount,
    rowGroupCount: 10,
    columnCount: 3,
    hasAnyStatistics: true,
  });
  const diff = (name, state, left, right, nullRatioDelta) => ({
    name,
    state,
    ...(left ? { left } : {}),
    ...(right ? { right } : {}),
    ...(nullRatioDelta === undefined ? {} : { nullRatioDelta }),
  });
  const idLeft = column("id", "INT32", 0, "1", "1000000");
  const idRight = column("id", "INT32", 0, "1", "1000000");

  const compare = {
    left: side("orders-2026-11-11.parquet", 1_000_000),
    right: side("orders-2026-11-12.parquet", 1_000_000),
    rowCountDelta: 0,
    columns: [
      diff("id", "same", idLeft, idRight, 0),
      diff(
        "region",
        "same",
        column("region", "UTF8", 0, "cn", "us"),
        column("region", "UTF8", 0, "cn", "us"),
        0,
      ),
    ],
    summary: { same: 2, changed: 0, added: 0, removed: 0, "type-changed": 0, uncomparable: 0 },
  };

  if (mode === "added-removed") {
    compare.columns = [
      diff("id", "same", idLeft, idRight, 0),
      diff("coupon", "added", undefined, column("coupon", "UTF8", 0.02, "av", "zz"), undefined),
      diff(
        "legacy_note",
        "removed",
        column("legacy_note", "UTF8", 0.5, "a", "z"),
        undefined,
        undefined,
      ),
    ];
    compare.summary = {
      same: 1,
      changed: 0,
      added: 1,
      removed: 1,
      "type-changed": 0,
      uncomparable: 0,
    };
  } else if (mode === "type") {
    compare.columns = [
      diff("id", "same", idLeft, idRight, 0),
      diff(
        "amount",
        "type-changed",
        column("amount", "INT32", 0.01, "0", "9999"),
        column("amount", "DOUBLE", 0.02, "0", "9999.5"),
        0.01,
      ),
    ];
    compare.summary = {
      same: 1,
      changed: 0,
      added: 0,
      removed: 0,
      "type-changed": 1,
      uncomparable: 0,
    };
  } else if (mode === "rows") {
    compare.right = side("orders-2026-11-12.parquet", 1_005_000);
    compare.rowCountDelta = 5_000;
  } else if (mode === "precision") {
    const stats = (name, type, extra) => ({
      name,
      type,
      state: "available",
      groupsWithStatistics: 10,
      ...extra,
    });
    compare.columns = [
      diff(
        "one_null",
        "changed",
        stats("one_null", "INT32", {
          nullCount: 0,
          nullRatio: 0,
          min: "1",
          max: "1000000",
        }),
        stats("one_null", "INT32", {
          nullCount: 1,
          nullRatio: 1 / 1_000_000,
          min: "1",
          max: "1000000",
        }),
        1 / 1_000_000,
      ),
      diff(
        "many_nulls",
        "changed",
        stats("many_nulls", "INT32", {
          nullCount: 0,
          nullRatio: 0,
          min: "1",
          max: "1000000",
        }),
        stats("many_nulls", "INT32", {
          nullCount: 999,
          nullRatio: 999 / 1_000_000,
          min: "1",
          max: "1000000",
        }),
        999 / 1_000_000,
      ),
      diff(
        "ratio_only",
        "changed",
        stats("ratio_only", "UTF8", { nullRatio: 0.25, min: "a", max: "z" }),
        stats("ratio_only", "UTF8", { nullRatio: 0.250001, min: "a", max: "z" }),
        0.000001,
      ),
      diff(
        "missing_nulls",
        "uncomparable",
        stats("missing_nulls", "INT32", {
          nullCount: 500,
          nullRatio: 0.5,
          min: "1",
          max: "1000000",
        }),
        stats("missing_nulls", "INT32", { min: "1", max: "1000000" }),
        undefined,
      ),
    ];
    compare.summary = {
      same: 0,
      changed: 3,
      added: 0,
      removed: 0,
      "type-changed": 0,
      uncomparable: 1,
    };
  } else if (mode === "long") {
    // A row whose name, type and both ranges are wider than their columns at 1500px. The panel
    // must wrap them (never silently clip) and the copy button must still yield the full text.
    const longName = "customer_billing_address_postal_code_normalized_v2";
    compare.columns = [
      diff(
        longName,
        "type-changed",
        column(
          longName,
          "DECIMAL(38, 9)",
          0.123456,
          "2026-01-01T00:00:00.000000Z",
          "2026-12-31T23:59:59.999999Z",
        ),
        column(
          longName,
          "FIXED_LEN_BYTE_ARRAY(128)",
          0.246913,
          "2025-06-15T12:30:45.123456Z",
          "2027-01-31T23:59:59.999999Z",
        ),
        0.123457,
      ),
      diff(
        "region",
        "same",
        column("region", "UTF8", 0, "cn", "us"),
        column("region", "UTF8", 0, "cn", "us"),
        0,
      ),
    ];
    compare.summary = {
      same: 1,
      changed: 0,
      added: 0,
      removed: 0,
      "type-changed": 1,
      uncomparable: 0,
    };
  }

  const payload = {
    requestId: 0,
    compare: mode === "unreadable" ? null : compare,
    ...(mode === "unreadable"
      ? { failedSide: "right", error: "not a parquet file (footer != PAR1)" }
      : {}),
  };
  return `<script>
(function () {
  const api = {
    postMessage(msg) {
      if (!msg || (msg.type !== 'compareReload' && msg.type !== 'init')) return;
      const requestId = msg.content && msg.content.requestId;
      setTimeout(function () {
        window.postMessage({
          type: 'compareData',
          content: Object.assign({}, ${JSON.stringify(payload)}, {
            requestId: typeof requestId === 'number' ? requestId : 0,
          }),
        }, '*');
      }, 40);
    },
    getState() { return undefined; },
    setState() {},
  };
  window.acquireVsCodeApi = function () { return api; };
})();
</script>`;
}

/**
 * The recording and reordering layer every fake host shares.
 *
 * The per-viewer stubs only know how to *answer*. Three things scenarios kept needing could not be
 * written against them: how many times the webview asked (`init` twice is a reload loop, and
 * nothing in the DOM says so), a reply that arrives late, and a reply that arrives for a request
 * nobody is waiting for. This script wraps the two seams every stub already goes through, so no
 * stub changes and no existing scenario can notice it:
 *
 *  - `acquireVsCodeApi().postMessage` (webview → host) is recorded in `sent`;
 *  - `window.postMessage` (host → webview, which is how every stub replies) is recorded in
 *    `delivered`, and a type that is *held* is queued instead of delivered.
 *
 * `?hold=a,b` holds those reply types from the first byte of the page, which is the only way to
 * hold a reply the page asks for while it mounts. `window.__bridge`:
 *
 *   sentCount(type) / sentOf(type)        what the webview posted
 *   deliveredOf(type)                     what actually reached the webview, in order
 *   hold(type) / release(type)            queue replies of a type / flush them in order and stop holding
 *   queued(type)                          how many replies of a type are waiting
 *   deliver(type, content)                post a reply the stub never made (a late or foreign one)
 */
function bridgeShim(nonce) {
  return `<script nonce="${nonce}">
(function () {
  const realPost = window.postMessage.bind(window);
  const sent = [];
  const delivered = [];
  const queue = [];
  const held = new Set(
    String(new URLSearchParams(location.search).get('hold') || '').split(',').filter(Boolean),
  );
  function entry(message) {
    const content = message.content;
    return {
      type: message.type,
      requestId: content && typeof content.requestId === 'number' ? content.requestId : undefined,
      content: content,
    };
  }
  window.postMessage = function (message, targetOrigin, transfer) {
    if (message && typeof message.type === 'string') {
      if (held.has(message.type)) {
        queue.push(message);
        return;
      }
      delivered.push(entry(message));
    }
    return realPost(message, targetOrigin, transfer);
  };
  const original = window.acquireVsCodeApi;
  let wrapped;
  window.acquireVsCodeApi = function () {
    if (wrapped) return wrapped;
    const api = original();
    wrapped = {
      postMessage(message) {
        if (message && typeof message.type === 'string') sent.push(entry(message));
        return api.postMessage(message);
      },
      getState() { return api.getState(); },
      setState(state) { return api.setState(state); },
    };
    return wrapped;
  };
  window.__bridge = {
    sent: sent,
    delivered: delivered,
    sentCount(type) { return sent.filter(function (m) { return m.type === type; }).length; },
    sentOf(type) { return sent.filter(function (m) { return m.type === type; }); },
    deliveredOf(type) { return delivered.filter(function (m) { return m.type === type; }); },
    hold(type) { held.add(type); },
    queued(type) { return queue.filter(function (m) { return m.type === type; }).length; },
    release(type) {
      held.delete(type);
      const rest = [];
      queue.splice(0).forEach(function (m) {
        if (m.type === type) window.postMessage(m, '*');
        else rest.push(m);
      });
      rest.forEach(function (m) { queue.push(m); });
    },
    deliver(type, content) { window.postMessage({ type: type, content: content }, '*'); },
  };
})();
</script>`;
}
export function startHarness(fixtures, port = 0) {
  if (!existsSync(join(WEBVIEW_ROOT, "index.html"))) {
    throw new Error("out/webview/index.html is missing — run `pnpm build` first");
  }
  const indexHtml = readFileSync(join(WEBVIEW_ROOT, "index.html"), "utf8");
  const entries = jsonlFixtures();
  const stats = { ranged: 0, full: 0 };
  const fixtureByUrl = new Map([
    ["/sample.parquet", fixtures.sample],
    ["/mixed.parquet", fixtures.mixed],
    ["/nested.parquet", fixtures.nested],
    ["/empty.parquet", fixtures.empty],
    ["/stats.parquet", fixtures.stats],
    ["/types.parquet", fixtures.types],
    ["/preview.parquet", fixtures.preview],
    ["/wide.parquet", fixtures.wide],
    ["/media.parquet", fixtures.media],
    ["/markdown.parquet", fixtures.markdown],
    ["/bad.parquet", fixtures.bad],
    ["/big.parquet", fixtures.big],
  ]);

  /**
   * `Cross-Origin-Resource-Policy` on every fixture response: the webview fetches parquet
   * fixtures from the harness origin, not from its own.
   */
  const addCrossOriginHeaders = (headers) => ({
    ...headers,
    "Cross-Origin-Resource-Policy": "cross-origin",
  });

  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname;

    if (path === "/stats") {
      res.writeHead(200, addCrossOriginHeaders({ "content-type": "application/json" }));
      res.end(JSON.stringify(stats));
      return;
    }

    // Fake host for the parquet search: the webview posts the same request it posts to the
    // extension, and the bundled service scans the fixture bytes.
    if (path === "/host/parquet-search" && req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 10_000) req.destroy();
      });
      req.on("end", async () => {
        try {
          const body = JSON.parse(raw);
          const file = fixtureByUrl.get(String(body.path ?? "").split("?")[0]);
          res.writeHead(200, addCrossOriginHeaders({ "content-type": "application/json" }));
          if (!file) {
            res.end(
              JSON.stringify({
                rows: null,
                columns: [],
                rowCount: 0,
                capped: false,
                cancelled: false,
                scanned: 0,
                error: "unknown fixture",
              }),
            );
            return;
          }
          const columns = Array.isArray(body.columns)
            ? body.columns.filter((position) => Number.isInteger(position))
            : undefined;
          res.end(JSON.stringify(await searchFixture(file, String(body.query ?? ""), columns)));
        } catch (error) {
          res.writeHead(500, addCrossOriginHeaders({ "content-type": "application/json" }));
          res.end(
            JSON.stringify({
              rows: null,
              columns: [],
              rowCount: 0,
              capped: false,
              cancelled: false,
              scanned: 0,
              error: String(error),
            }),
          );
        }
      });
      return;
    }

    // Whole-file filters use the same service as the extension host; only the transport is fake.
    if (path === "/host/parquet-filter" && req.method === "POST") {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 100_000) req.destroy();
      });
      req.on("end", async () => {
        try {
          const body = JSON.parse(raw);
          const file = fixtureByUrl.get(String(body.path ?? "").split("?")[0]);
          res.writeHead(200, addCrossOriginHeaders({ "content-type": "application/json" }));
          if (!file) {
            res.end(
              JSON.stringify({
                rows: null,
                rowCount: 0,
                capped: false,
                cancelled: false,
                scanned: 0,
                error: "unknown fixture",
              }),
            );
            return;
          }
          res.end(
            JSON.stringify(
              await filterFixture(file, Array.isArray(body.filters) ? body.filters : []),
            ),
          );
        } catch (error) {
          res.writeHead(500, addCrossOriginHeaders({ "content-type": "application/json" }));
          res.end(
            JSON.stringify({
              rows: null,
              rowCount: 0,
              capped: false,
              cancelled: false,
              scanned: 0,
              error: String(error),
            }),
          );
        }
      });
      return;
    }

    // The profile messages are the same three services the extension host runs (footer-only
    // metadata, one-column scan, structured-column empty shares), against the served fixture.
    // `?profile=1` still gates whether the page stub asks; the answers themselves are never
    // hand-written per fixture or per column.
    if (
      (path === "/host/parquet-profile" ||
        path === "/host/parquet-column-scan" ||
        path === "/host/parquet-empty-share") &&
      req.method === "POST"
    ) {
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
        if (raw.length > 100_000) req.destroy();
      });
      req.on("end", async () => {
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          body = {};
        }
        const file = fixtureByUrl.get(String(body.path ?? "").split("?")[0]);
        const failure =
          path === "/host/parquet-profile"
            ? { profile: null }
            : path === "/host/parquet-column-scan"
              ? { scan: null }
              : { shares: null };
        const respond = (status, payload) => {
          res.writeHead(status, addCrossOriginHeaders({ "content-type": "application/json" }));
          res.end(JSON.stringify(payload));
        };
        if (!file) {
          respond(200, { ...failure, error: "unknown fixture" });
          return;
        }
        try {
          if (path === "/host/parquet-profile") {
            respond(200, await profileFixture(file));
          } else if (path === "/host/parquet-column-scan") {
            respond(200, await columnScanFixture(file, String(body.name ?? "")));
          } else {
            const names = Array.isArray(body.names)
              ? body.names.filter((name) => typeof name === "string")
              : [];
            respond(200, await emptySharesFixture(file, names));
          }
        } catch (error) {
          respond(500, { ...failure, error: String(error) });
        }
      });
      return;
    }

    if (
      path === "/harness" ||
      path === "/harness-parquet" ||
      path === "/harness-route" ||
      path === "/harness-json"
    ) {
      const route =
        path === "/harness-json"
          ? "json"
          : path === "/harness-parquet"
            ? "parquet"
            : path === "/harness-route"
              ? (url.searchParams.get("route") ?? "html")
              : "jsonl";
      const theme = url.searchParams.get("theme") === "light" ? LIGHT : DARK;
      const many = Math.min(Math.max(Number(url.searchParams.get("many") ?? 0) || 0, 0), 5000);
      const wide = Math.min(Math.max(Number(url.searchParams.get("wide") ?? 0) || 0, 0), 80);
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 0) || 0, 0), 500);
      const jsonl =
        wide > 0
          ? wideFixtures(wide)
          : many > 0
            ? manyFixtures(many)
            : url.searchParams.get("nested") === "1"
              ? nestedFixtures()
              : url.searchParams.get("edge") === "1"
                ? edgeFixtures()
                : url.searchParams.get("audio") === "1"
                  ? (() => {
                      const value = { id: 20, audio: TINY_WAV };
                      const text = JSON.stringify(value);
                      return [
                        ...entries,
                        {
                          index: entries.length,
                          kind: "value",
                          raw: `${text.slice(0, 120)}…`,
                          text,
                          size: text.length,
                          textChars: text.length,
                          textTruncated: false,
                          label: "20",
                          value,
                        },
                      ];
                    })()
                  : url.searchParams.get("markdown") === "1"
                    ? (() => {
                        const value = {
                          id: 19,
                          readme:
                            '# JSONL README\n\nA **bold** paragraph with [docs](https://example.com/docs) and [bad](javascript:alert(1)).\n\n![remote](https://example.com/logo.png)\n\n<span onclick="window.__jsonlMarkdownXss = 1">unsafe</span>',
                        };
                        const text = JSON.stringify(value);
                        return [
                          ...entries,
                          {
                            index: entries.length,
                            kind: "value",
                            raw: `${text.slice(0, 120)}…`,
                            text,
                            size: text.length,
                            textChars: text.length,
                            textTruncated: false,
                            label: "19",
                            value,
                          },
                        ];
                      })()
                    : entries;
      const stub =
        path === "/harness-json"
          ? jsonStub(
              url.searchParams.get("mode") ?? "array",
              Math.min(Math.max(Number(url.searchParams.get("records") ?? 5) || 5, 1), 5000),
              url.searchParams.get("buffer") === "1",
              url.searchParams.get("nested") === "1",
            )
          : route === "compare"
            ? compareStub(url.searchParams.get("case") ?? "same")
            : path === "/harness-route"
              ? smokeStub(url.searchParams.get("route") ?? "html")
              : route === "parquet"
                ? parquetStub(fixtures)
                : jsonlStub(
                    url.searchParams.get("empty") === "1" ? [] : jsonl,
                    limit,
                    url.searchParams.get("indexing") === "1",
                  );
      // The real policy, from `src/common/webviewCsp.ts`. The only local addition is the
      // nonce: the injected stub is inline, and production has no inline script at all.
      const origin = `http://${req.headers.host}`;
      const nonce = randomBytes(16).toString("base64");
      const csp = buildWebviewCsp(origin).replace(
        `script-src ${origin} `,
        `script-src ${origin} 'nonce-${nonce}' `,
      );
      // Same helper the extension uses: a shell whose `<base>` cannot be rewritten makes this
      // run fail, which is the point — the alternative is a green suite and a black webview.
      const processShim = `<script nonce="${nonce}">window.process={env:{},platform:"browser",arch:"x64",version:"",versions:{},emit:()=>false};</script>`;
      const html = applyWebviewBase(indexHtml, origin)
        .replace(
          /<meta id="office-configs"[^>]*>/,
          `<meta id="office-configs" data-config='${JSON.stringify({
            route,
            ...(url.searchParams.get("lang") ? { language: url.searchParams.get("lang") } : {}),
          })}'>`,
        )
        .replace("{{csp}}", csp)
        .replace(
          '<script type="module"',
          `<style>${theme}</style>\n${processShim}\n${stub.replace("<script>", `<script nonce="${nonce}">`)}\n${bridgeShim(nonce)}\n<script type="module"`,
        );
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (path === "/codicon.ttf") {
      const font = join(repoRoot, "node_modules", "@vscode", "codicons", "dist", "codicon.ttf");
      if (!existsSync(font)) {
        res.writeHead(404).end("missing font");
        return;
      }
      res.writeHead(200, addCrossOriginHeaders({ "content-type": "font/ttf" }));
      res.end(readFileSync(font));
      return;
    }

    // The Word route fetches its document by path (`loadOfficeBuffer` throws on an empty
    // buffer), so the fixture has to be a real docx served over HTTP.
    if (path === "/smoke.docx") {
      res.writeHead(
        200,
        addCrossOriginHeaders({
          "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }),
      );
      res.end(readFileSync(fixtures.docx));
      return;
    }

    if (
      path === "/sample.parquet" ||
      path === "/mixed.parquet" ||
      path === "/big.parquet" ||
      path === "/nested.parquet" ||
      path === "/empty.parquet" ||
      path === "/stats.parquet" ||
      path === "/types.parquet" ||
      path === "/preview.parquet" ||
      path === "/wide.parquet" ||
      path === "/media.parquet" ||
      path === "/markdown.parquet" ||
      path === "/bad.parquet"
    ) {
      const file =
        path === "/sample.parquet"
          ? fixtures.sample
          : path === "/mixed.parquet"
            ? fixtures.mixed
            : path === "/nested.parquet"
              ? fixtures.nested
              : path === "/empty.parquet"
                ? fixtures.empty
                : path === "/stats.parquet"
                  ? fixtures.stats
                  : path === "/types.parquet"
                    ? fixtures.types
                    : path === "/preview.parquet"
                      ? fixtures.preview
                      : path === "/wide.parquet"
                        ? fixtures.wide
                        : path === "/media.parquet"
                          ? fixtures.media
                          : path === "/markdown.parquet"
                            ? fixtures.markdown
                            : path === "/bad.parquet"
                              ? fixtures.bad
                              : fixtures.big;
      // `?delay=ms` slows every response for that URL. A scenario that needs "a document is
      // still opening" (a stale reply arriving mid-load) cannot get that window from a local
      // fixture that answers in a millisecond.
      const delay = Math.min(Math.max(Number(url.searchParams.get("delay") ?? 0) || 0, 0), 5000);
      const respond = () =>
        serveParquet(req, res, file, stats, url.searchParams.get("range") !== "off");
      if (delay > 0) setTimeout(respond, delay);
      else respond();
      return;
    }

    if (path.startsWith("/resource/")) {
      const asset = join(repoRoot, decodeURIComponent(path));
      if (!existsSync(asset)) {
        res.writeHead(404).end("not found");
        return;
      }
      res.writeHead(
        200,
        addCrossOriginHeaders({
          "content-type": MIME[extname(asset)] ?? "application/octet-stream",
        }),
      );
      res.end(readFileSync(asset));
      return;
    }

    const file = join(WEBVIEW_ROOT, path.replace(/^\//, ""));
    if (!existsSync(file) || path.endsWith("/")) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(
      200,
      addCrossOriginHeaders({ "content-type": MIME[extname(file)] ?? "application/octet-stream" }),
    );
    res.end(readFileSync(file));
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const actual = server.address().port;
      resolve({
        port: actual,
        url: `http://127.0.0.1:${actual}`,
        stats,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}
