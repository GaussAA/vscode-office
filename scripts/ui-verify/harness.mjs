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
const { searchFixture, filterFixture } = await import(
  pathToFileURL(join(searchHostDir, "parquet-search-host.mjs")).href
);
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
        const head = matched.slice(0, 3);
        setTimeout(function () {
          if (cancelled.has(requestId)) return;
          window.postMessage({ type: 'jsonlSearchBatch', content: { requestId: requestId, query: q, entries: head, scanned: Math.floor(summaries.length / 2), total: summaries.length, matches: head.length, done: false, capped: false } }, '*');
        }, 80);
        setTimeout(function () {
          if (cancelled.has(requestId)) return;
          window.postMessage({ type: 'jsonlSearchBatch', content: { requestId: requestId, query: q, entries: matched.slice(3), scanned: summaries.length, total: summaries.length, matches: matched.length, done: true, capped: false } }, '*');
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
  const byteSize = fixtures.reduce((total, entry) => total + entry.size + 1, 0);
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
        const needle = query.toLowerCase();
        const matched = fixtures.filter(function (entry) {
          return (entry.text || entry.raw || '').toLowerCase().indexOf(needle) >= 0;
        }).map(function (entry) {
          const raw = entry.text || entry.raw || '';
          const at = raw.toLowerCase().indexOf(needle);
          const snippet = at < 0 ? raw.slice(0, 80) : (at > 20 ? '…' : '') + raw.slice(Math.max(0, at - 20), at + needle.length + 30) + (at + needle.length + 30 < raw.length ? '…' : '');
          return { index: entry.index, count: 1, snippet: snippet };
        });
        const half = Math.ceil(matched.length / 2);
        setTimeout(function () {
          if (cancelled.has(requestId)) return;
          post('jsonSearchBatch', { requestId: requestId, query: query, records: matched.slice(0, half), scanned: Math.floor(rawLength() / 2), total: rawLength(), matches: half, done: matched.length === 0, capped: false });
        }, 80);
        setTimeout(function () {
          if (cancelled.has(requestId)) return;
          post('jsonSearchBatch', { requestId: requestId, query: query, records: matched.slice(half), scanned: rawLength(), total: rawLength(), matches: matched.length, done: true, capped: false });
        }, 180);
      }
      if (msg.type === 'jsonOpenText') {
        window.__jsonOpenText = true;
      }
    },
    getState() { return undefined; },
    setState() {},
  };

  function rawLength() {
    return fixtures.reduce(function (total, entry) { return total + (entry.raw || '').length; }, 0);
  }

  window.acquireVsCodeApi = function () { return api; };
})();
</script>`;
}
function parquetStub(fixtures) {
  // A virtual document arrives inline; the host sends it base64-encoded because a `number[]`
  // costs 5-8x the file on the JSON bridge. `?inline=1` exercises that decode path.
  const inlineBase64 = readFileSync(fixtures.mixed).toString("base64");
  /**
   * The canned answer to a profile request, matching `/mixed.parquet` column for column.
   *
   * `?profile=1` turns it on; without the flag the fake host stays silent, which is the
   * control case — a viewer must not invent null rates when the host never answers.
   */
  /**
   * The fake host answers a column scan when `?profile=1` is set. The payload matches
   * `/mixed.parquet`: 300 rows, two values in the top-N.
   */
  const profile = {
    rowCount: 3000,
    rowGroupCount: 2,
    hasAnyStatistics: true,
    columns: [
      {
        name: "id",
        type: "INT32",
        state: "available",
        groupsWithStatistics: 2,
        nullCount: 0,
        nullRatio: 0,
      },
      {
        name: "name",
        type: "STRING",
        state: "available",
        groupsWithStatistics: 2,
        nullCount: 360,
        nullRatio: 0.12,
      },
      { name: "active", type: "BOOLEAN", state: "missing", groupsWithStatistics: 0 },
      { name: "score", type: "DOUBLE", state: "partial", groupsWithStatistics: 1 },
    ],
  };
  /**
   * The answer for the nested fixture (`/nested.parquet`): LIST and STRUCT columns have no
   * row-level statistics, so they are state `nested` and the rail offers a scan instead.
   */
  const nestedProfile = {
    rowCount: 6,
    rowGroupCount: 1,
    hasAnyStatistics: true,
    columns: [
      {
        name: "id",
        type: "STRING",
        state: "available",
        groupsWithStatistics: 1,
        nullCount: 0,
        nullRatio: 0,
      },
      { name: "tags", type: "LIST", state: "nested", groupsWithStatistics: 0 },
      { name: "meta", type: "STRUCT", state: "nested", groupsWithStatistics: 0 },
    ],
  };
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
            window.postMessage({ type: 'parquetSearchData', content: { requestId: requestId, rows: null, columns: [], error: String(error) } }, '*');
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
        const shares = params.get('nested') === '1'
          ? names.map(function (name) {
              if (name === 'tags') return { name: name, scanned: 6, rowCount: 6, complete: true, nulls: 2, empties: 2, emptyRatio: 4 / 6 };
              if (name === 'meta') return { name: name, scanned: 6, rowCount: 6, complete: true, nulls: 2, empties: 0, emptyRatio: 2 / 6 };
              return { name: name, scanned: 6, rowCount: 6, complete: true, nulls: 0, empties: 0, emptyRatio: 0 };
            })
          : [];
        setTimeout(function () {
          window.postMessage({ type: 'parquetEmptyShareScanProgress', content: { requestId: requestId, scanned: 3, total: 6 } }, '*');
        }, 30);
        setTimeout(function () {
          window.postMessage({ type: 'parquetEmptyShareScanData', content: { requestId: requestId, shares: shares } }, '*');
        }, 120);
        return;
      }
      if (msg.type === 'parquetColumnScan') {
        if (params.get('profile') !== '1') return;
        const requestId = msg.content && msg.content.requestId;
        const name = String(msg.content && msg.content.name);
        const scan = params.get('nested') === '1'
          ? name === 'tags'
            ? { name: name, scanned: 6, rowCount: 6, complete: true, distinct: 2, nulls: 2, empties: 2, emptyRatio: 4 / 6, top: [
                { value: '["ko","en"]', count: 1 },
                { value: '["ja"]', count: 1 },
              ] }
            : name === 'id'
              ? { name: name, scanned: 6, rowCount: 6, complete: true, distinct: 5, nulls: 0, empties: 1, emptyRatio: 1 / 6, top: [
                  { value: 'row-1', count: 1 },
                ] }
              : { name: name, scanned: 6, rowCount: 6, complete: true, distinct: 2, nulls: 2, empties: 0, emptyRatio: 2 / 6, top: [] }
          : { name: name, scanned: 300, rowCount: 300, complete: true, distinct: 98,
              nulls: name === 'name' ? 12 : 0,
              empties: 0,
              emptyRatio: name === 'name' ? 12 / 300 : 0,
              top: [
                { value: 'service-a-0', count: 40 },
                { value: 'service-b-1', count: 31 },
              ] };
        setTimeout(function () {
          window.postMessage({ type: 'parquetColumnScanData', content: { requestId: requestId, scan: scan } }, '*');
        }, 40);
        return;
      }
      if (msg.type === 'parquetProfile') {
        if (params.get('profile') !== '1') return;
        const requestId = msg.content && msg.content.requestId;
        const answer = params.get('nested') === '1'
          ? ${JSON.stringify(nestedProfile)}
          : ${JSON.stringify(profile)};
        setTimeout(function () {
          window.postMessage({ type: 'parquetProfileData', content: { requestId: requestId, profile: answer } }, '*');
        }, 40);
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
 * cannot be read, or a row-count move. The payloads are computed host-side because the panel's
 * job is to render a diff someone else computed; a browser-side fixture would let the shape
 * drift away from `ParquetCompare` without any test noticing.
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
            res.end(JSON.stringify({ rows: null, columns: [], error: "unknown fixture" }));
            return;
          }
          const columns = Array.isArray(body.columns)
            ? body.columns.filter((position) => Number.isInteger(position))
            : undefined;
          res.end(JSON.stringify(await searchFixture(file, String(body.query ?? ""), columns)));
        } catch (error) {
          res.writeHead(500, addCrossOriginHeaders({ "content-type": "application/json" }));
          res.end(JSON.stringify({ rows: null, columns: [], error: String(error) }));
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
              scanned: 0,
              error: String(error),
            }),
          );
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
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? 0) || 0, 0), 500);
      const jsonl =
        many > 0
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
          `<meta id="office-configs" data-config='${JSON.stringify({ route })}'>`,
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
