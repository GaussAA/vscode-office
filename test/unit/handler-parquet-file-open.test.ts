import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { parquetWriteBuffer, type ColumnSource } from "hyparquet-writer";

/**
 * Exercises the real `useParquetFileOpen` hook with a tiny hook runtime and the real webview
 * bridge module. The host→webview `open` message is the seam: overlapping opens, reloads and
 * retries are all driven as messages, and files come from a fake Range-capable server so a
 * slow older read can resolve after a newer one.
 */
const reactStandIn = new URL("./helpers/fakeReact.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react") {
      return { url: reactStandIn, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

class MemoryStorage {
  private values = new Map<string, string>();

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    this.values.set(key, String(value));
  }
}

const storage = new MemoryStorage();
const messageListeners: Array<(event: { data: unknown }) => void> = [];
const outgoing: Array<{ type: string; content?: unknown }> = [];
const fakeWindow = {
  addEventListener(type: string, callback: (event: { data: unknown }) => void) {
    if (type === "message") messageListeners.push(callback);
  },
  acquireVsCodeApi() {
    return {
      postMessage(message: { type: string; content?: unknown }) {
        outgoing.push(message);
      },
    };
  },
};

Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

interface FakeServerFile {
  bytes: Uint8Array;
  gate?: Promise<void>;
}

const server = new Map<string, FakeServerFile>();
let fetchCalls = 0;

function fakeResponse(status: number, body: Uint8Array, total: number, start: number, end: number) {
  return {
    ok: true,
    status,
    headers: {
      get(name: string) {
        return name.toLowerCase() === "content-range" ? `bytes ${start}-${end}/${total}` : null;
      },
    },
    async arrayBuffer() {
      return body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength);
    },
  };
}

async function fakeFetch(input: unknown, init?: { headers?: Record<string, string> }) {
  fetchCalls += 1;
  const url = String(input);
  const entry = server.get(url);
  if (!entry) throw new Error(`no fake file for ${url}`);
  // Snapshot before waiting: a later overwrite must not change the bytes this fetch serves.
  const bytes = entry.bytes;
  const gate = entry.gate;
  if (gate) await gate;
  const range = init?.headers?.Range;
  let start = 0;
  let end = Math.max(0, bytes.byteLength - 1);
  let status = 200;
  const match = range ? /bytes=(\d+)-(\d*)/.exec(range) : null;
  if (match) {
    start = Number(match[1]);
    end = Math.min(bytes.byteLength - 1, match[2] ? Number(match[2]) : bytes.byteLength - 1);
    status = 206;
  }
  const body = bytes.slice(start, end + 1);
  return fakeResponse(status, body, bytes.byteLength, start, end);
}

Object.defineProperty(globalThis, "fetch", { value: fakeFetch, configurable: true });

const { createFakeReactHarness } = await import("./helpers/fakeReact.ts");
const { useParquetFileOpen } = await import("../../src/react/view/parquet/useParquetFileOpen.ts");
const { saveParquetUi, clearParquetUiStorage } =
  await import("../../src/react/view/parquet/parquetUiState.ts");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  probe: () => T | undefined | null | false,
  description: string,
  timeoutMs = 2_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = probe();
    if (value) return value;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${description}`);
}

function parquetBytes(columnNames: string[], rowCount: number): Uint8Array {
  const columns: ColumnSource[] = columnNames.map((name, position) => {
    if (position === 0) {
      return {
        name,
        data: Int32Array.from({ length: rowCount }, (_, index) => index + 1),
        type: "INT32",
      };
    }
    return {
      name,
      data: Array.from({ length: rowCount }, (_, index) => `${name}-${index}`),
      type: "STRING",
    };
  });
  return new Uint8Array(parquetWriteBuffer({ columnData: columns }));
}

interface OpenPayload {
  path: string;
  fileName: string;
  documentCacheId: string;
  ext: string;
  scheme: string;
  readOnly: boolean;
  size?: number;
  mtimeMs?: number;
  error?: string;
  bufferBase64?: string;
  buffer?: number[];
  tooLarge?: boolean;
}

function payloadFor(path: string, cacheId: string, extra: Partial<OpenPayload> = {}): OpenPayload {
  return {
    path,
    fileName: path.split("/").pop() ?? "data.parquet",
    documentCacheId: cacheId,
    ext: ".parquet",
    scheme: "https",
    readOnly: true,
    size: server.get(path)?.bytes.byteLength,
    mtimeMs: 1,
    ...extra,
  };
}

function sendOpen(payload: OpenPayload) {
  for (const listener of messageListeners) {
    listener({ data: { type: "open", content: payload } });
  }
}

function createHarness() {
  clearParquetUiStorage();
  storage.clear();
  outgoing.length = 0;
  fetchCalls = 0;

  const state = {
    fileInfo: null as any,
    error: null as string | null,
    filters: [] as any[],
    resetSearchCalls: [] as Array<boolean | undefined>,
    resetFilters: 0,
    resetSessions: 0,
    disposedReaders: 0,
    attachedSessions: [] as any[],
    attachedReaders: [] as any[],
    requestedProfiles: 0,
    loadedShares: [] as any[],
    page: -1,
    documentKey: undefined as string | undefined,
    selectedColumns: [] as number[],
    showOnlySelected: false,
    searchScope: "all",
    detailHeight: 0,
    detailMediaRatio: 0,
    siderWidth: 0,
    fieldFilter: "",
    activeColumn: null as number | null,
    selectionCleared: 0,
    pinCleared: 0,
  };

  const valueSetter =
    <K extends keyof typeof state>(key: K) =>
    (next: (typeof state)[K] | ((current: (typeof state)[K]) => (typeof state)[K])) => {
      state[key] =
        typeof next === "function"
          ? (next as (current: (typeof state)[K]) => (typeof state)[K])(state[key])
          : next;
    };

  const options = {
    fileInfo: null,
    error: null,
    attachFileInfo: (info: any) => {
      state.fileInfo = info;
    },
    attachSession: (session: any) => {
      state.attachedSessions.push(session);
    },
    attachRowsReader: (reader: any) => {
      state.attachedReaders.push(reader);
    },
    resetSession: () => {
      state.resetSessions += 1;
    },
    disposeRowsReader: () => {
      state.disposedReaders += 1;
    },
    setFileInfo: valueSetter("fileInfo"),
    setError: valueSetter("error"),
    setPage: valueSetter("page"),
    setDocumentKey: valueSetter("documentKey"),
    setFieldFilter: valueSetter("fieldFilter"),
    setSelectedColumns: valueSetter("selectedColumns"),
    setShowOnlySelected: valueSetter("showOnlySelected"),
    setSearchScope: valueSetter("searchScope"),
    setDetailHeight: valueSetter("detailHeight"),
    setDetailMediaRatio: valueSetter("detailMediaRatio"),
    setSiderWidth: valueSetter("siderWidth"),
    resetProfileForLoad: () => {},
    loadShares: (scope: any) => {
      state.loadedShares.push(scope);
    },
    requestProfile: () => {
      state.requestedProfiles += 1;
    },
    resetPage: () => {},
    clearSelection: () => {
      state.selectionCleared += 1;
    },
    setActiveColumn: valueSetter("activeColumn"),
    clearPin: () => {
      state.pinCleared += 1;
    },
    resetSearch: (clearQuery?: boolean) => {
      state.resetSearchCalls.push(clearQuery);
    },
    resetRowFilters: () => {
      state.resetFilters += 1;
      state.filters = [];
    },
    restoreRowFilters: (filters: any[]) => {
      state.filters = filters;
    },
    getRowFilters: () => state.filters,
    resetFindMode: () => {
      state.filters = [];
    },
  };

  const react = createFakeReactHarness();
  const component = () =>
    useParquetFileOpen({ ...options, fileInfo: state.fileInfo, error: state.error } as never);
  let result = react.render(component);
  return {
    state,
    outgoing,
    get result() {
      return result;
    },
    rerender() {
      result = react.render(component);
      return result;
    },
    unmount: () => react.unmount(),
  };
}

test("open generation: a slow older open cannot overwrite the newer session", async () => {
  const url = "https://webview.test/doc.parquet";
  const cacheId = "file:generation-doc";
  let releaseOld: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  server.set(url, { bytes: parquetBytes(["id", "oldColumn"], 3), gate });

  const h = createHarness();
  try {
    sendOpen(payloadFor(url, cacheId));
    await waitFor(() => fetchCalls >= 1, "the first open to start reading");

    // The file is overwritten while the first read is still in flight, and a newer open arrives.
    server.set(url, { bytes: parquetBytes(["id", "newColumn", "extra"], 7) });
    sendOpen(payloadFor(url, cacheId));
    await waitFor(
      () => h.state.fileInfo?.columns?.some((column: any) => column.name === "newColumn"),
      "the newer open to finish",
    );
    assert.equal(h.state.fileInfo.columns.length, 3);
    assert.equal(h.state.attachedSessions.at(-1)?.rowCount, 7);

    releaseOld();
    await sleep(80);
    h.rerender();

    assert.deepEqual(
      h.state.fileInfo.columns.map((column: any) => column.name),
      ["id", "newColumn", "extra"],
      "the old open must not repaint fileInfo after the new one landed",
    );
    assert.equal(
      h.state.attachedSessions.at(-1)?.rowCount,
      7,
      "the old open must not attach its session",
    );
    assert.equal(h.state.error, null, "a stale completion is not an error");
    assert.equal(h.state.attachedSessions.length, 1, "only the winning open creates a session");
  } finally {
    releaseOld();
    h.unmount();
  }
});

test("reload: keeps the logical row, applicable filters and the search query, and announces success", async () => {
  const url = "https://webview.test/reload.parquet";
  const cacheId = "file:reload-doc";
  server.set(url, { bytes: parquetBytes(["id", "name", "oldOnly"], 5) });

  const h = createHarness();
  try {
    saveParquetUi(cacheId, { row: 123 });
    assert.equal(outgoing.filter((message) => message.type === "init").length, 1);
    sendOpen(payloadFor(url, cacheId));
    await waitFor(() => h.state.fileInfo?.columns?.length === 3, "the initial open");
    assert.deepEqual(h.state.resetSearchCalls, [true], "a first open clears any old query");
    // Rules are transient: seed them after the first open as if the user had built them in
    // this session. A same-document reload captures and restores only still-applicable rules.
    h.state.filters = [
      { column: "name", query: "alpha", operator: "contains" },
      { column: "oldOnly", query: "gone", operator: "contains" },
    ];

    server.set(url, { bytes: parquetBytes(["id", "name", "newOnly"], 300) });
    sendOpen(payloadFor(url, cacheId));
    await waitFor(
      () => h.state.fileInfo?.columns?.some((column: any) => column.name === "newOnly"),
      "the reload to finish",
    );

    assert.equal(
      h.state.resetSearchCalls.at(-1),
      false,
      "a reload clears stale results but keeps the query text",
    );
    assert.deepEqual(
      h.state.filters,
      [{ column: "name", query: "alpha", operator: "contains" }],
      "filters survive when their column still exists; ones that no longer apply are dropped",
    );

    const session = h.state.attachedSessions.at(-1);
    assert.ok(session, "the reload attached a new session");
    assert.equal(session.isRestorePending, true);
    assert.equal(
      session.fitPageSize(20),
      Math.floor(123 / 20),
      "the new session restores the reader to the saved logical row",
    );
    assert.equal(
      outgoing.filter((message) => message.type === "parquetReloaded").length,
      1,
      "the webview announces exactly one successful reload",
    );
  } finally {
    h.unmount();
  }
});

test("failure: a host read error is visible with its reason and a later open retries", async () => {
  const url = "https://webview.test/retry.parquet";
  const cacheId = "file:retry-doc";
  server.delete(url);

  const h = createHarness();
  try {
    sendOpen(payloadFor(url, cacheId, { error: "EACCES: permission denied" }));
    await waitFor(() => h.rerender().failure, "the visible failure");
    assert.match(h.result.failure?.raw ?? "", /EACCES: permission denied/);
    assert.equal(h.result.loading, false);

    server.set(url, { bytes: parquetBytes(["id", "name"], 4) });
    sendOpen(payloadFor(url, cacheId));
    await waitFor(() => h.state.fileInfo?.columns?.length === 2, "the retry to load");
    h.rerender();
    assert.equal(h.result.failure, null, "a successful retry clears the error pane");
    assert.equal(h.state.error, null);
    assert.equal(h.result.loading, false);
  } finally {
    h.unmount();
  }
});

test("reload failure: shows the reason and a later open retries cleanly", async () => {
  const url = "https://webview.test/reload-failure.parquet";
  const cacheId = "file:reload-failure-doc";
  server.set(url, { bytes: parquetBytes(["id", "name"], 30) });

  const h = createHarness();
  try {
    sendOpen(payloadFor(url, cacheId));
    await waitFor(() => h.state.fileInfo?.columns?.length === 2, "the initial open");

    server.set(url, { bytes: new TextEncoder().encode("not a parquet file") });
    sendOpen(payloadFor(url, cacheId));
    await waitFor(() => h.state.error, "the visible reload failure");
    h.rerender();
    assert.match(h.result.failure?.raw ?? "", /footer|PAR1|parquet/i);
    assert.equal(h.result.loading, false);

    server.set(url, { bytes: parquetBytes(["id", "name"], 40) });
    sendOpen(payloadFor(url, cacheId));
    await waitFor(() => h.state.fileInfo?.rowCount === 40, "the successful retry");
    h.rerender();
    assert.equal(h.state.error, null);
    assert.equal(h.result.failure, null);
    assert.equal(h.result.loading, false);
  } finally {
    h.unmount();
  }
});

test("search: clearing results on reload keeps the query through the real search hook", async () => {
  const { useParquetSearch } = await import("../../src/react/view/parquet/useParquetSearch.ts");
  const react = createFakeReactHarness();
  const requests: unknown[] = [];
  const args = {
    fileInfoRef: { current: null },
    sessionRef: { current: null },
    page: 0,
    goToPage: () => {},
    focusColumn: () => {},
    onError: () => {},
    scope: "all" as const,
    activeColumn: null,
    visibleColumns: [] as number[],
    requestSearch: (request: unknown) => requests.push(request),
    cancelHostSearch: () => {},
  };
  const component = () => useParquetSearch(args as never);
  try {
    let search = react.render(component);
    search.handleQueryChange("needle");
    search = react.render(component);
    assert.equal(search.query, "needle");

    search.resetSearch(false);
    search = react.render(component);
    assert.equal(search.query, "needle", "resetSearch(false) keeps the query text");
    assert.equal(search.matchRows.size, 0, "stale hits are dropped with the old bytes");
    assert.equal(search.searching, false);
    assert.deepEqual(requests, [], "no request is issued against the old file");
  } finally {
    react.unmount();
  }
});
