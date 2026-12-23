import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parquetWriteBuffer } from "hyparquet-writer";

/**
 * The parquet reload listener is registered by `handleCommonEvent` while the host search-cache
 * cleanup is registered by the parquet provider. This suite drives the real provider
 * composition (`Handler.bind` → `handleCommonEvent` → `OfficeViewerProvider.resolveCustomEditor`)
 * with a small `vscode` stand-in, because a unit test of either listener alone cannot see one
 * listener silently replacing the other.
 */
const vscodeStandIn = new URL("./helpers/fakeVscode.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") {
      return { url: vscodeStandIn, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const fakeVscode = await import("./helpers/fakeVscode.ts");
const { OfficeViewerProvider } = await import("../../src/provider/officeViewerProvider.ts");
const { ReactApp } = await import("../../src/common/reactApp.ts");
const { buildDocumentCacheId } = await import("../../src/provider/handlers/officeContent.ts");

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
type FakeUri = InstanceType<typeof fakeVscode.FakeUri>;

interface PostedMessage {
  type: string;
  content?: any;
}

function createPanel() {
  let receive: (message: PostedMessage) => void = () => {};
  let disposed: (() => void) | undefined;
  const posted: PostedMessage[] = [];
  const webview = {
    options: undefined as unknown,
    html: "",
    cspSource: "vscode-webview://test",
    asWebviewUri: (uri: FakeUri) => uri,
    postMessage: (message: PostedMessage) => {
      posted.push(message);
      return Promise.resolve(true);
    },
    onDidReceiveMessage: (callback: (message: PostedMessage) => void) => {
      receive = callback;
      return { dispose: () => {} };
    },
  };
  const panel = {
    webview,
    posted,
    onDidDispose: (callback: () => void) => {
      disposed = callback;
      return { dispose: () => {} };
    },
    receive: (message: PostedMessage) => receive(message),
    dispose: () => disposed?.(),
  };
  return panel;
}

function parquetBytes(names: string[]): Uint8Array {
  return new Uint8Array(
    parquetWriteBuffer({
      columnData: [
        {
          name: "id",
          data: Int32Array.from(names.map((_name, index) => index + 1)),
          type: "INT32",
        },
        { name: "name", data: names, type: "STRING" },
      ],
    }),
  );
}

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
    await sleep(10);
  }
  throw new Error(`timed out waiting for ${description}`);
}

async function openFixture() {
  const dir = mkdtempSync(join(tmpdir(), "parquet-reload-"));
  const filePath = join(dir, "data.parquet");
  const uri = fakeVscode.Uri.file(filePath);
  writeFileSync(filePath, parquetBytes(["old-needle", "old-other"]));

  fakeVscode.fakeVscodeState.watchers.length = 0;
  fakeVscode.fakeVscodeState.statusMessages.length = 0;
  fakeVscode.fakeVscodeState.postedOpenErrors.length = 0;
  fakeVscode.fakeVscodeState.statCalls.length = 0;

  const context = {
    extensionUri: fakeVscode.Uri.file(repoRoot),
    extensionPath: repoRoot,
    globalStorageUri: fakeVscode.Uri.file(join(dir, "storage")),
    subscriptions: [] as unknown[],
  };
  ReactApp.init(context as never);
  const provider = new OfficeViewerProvider(context as never);
  const panel = createPanel();
  await provider.resolveCustomEditor(
    { uri, dispose: () => {} } as never,
    panel as never,
    {} as never,
  );

  // `useParquetFileOpen` sends `init` when it mounts; that is what asks the host for `open`.
  panel.receive({ type: "init" });
  const opens = () => panel.posted.filter((message) => message.type === "open");
  await waitFor(() => opens().length >= 1, "the initial open message");

  const search = async (requestId: number, query: string) => {
    panel.receive({ type: "parquetSearch", content: { requestId, query } });
    return waitFor(
      () =>
        panel.posted.find(
          (message) =>
            message.type === "parquetSearchData" && message.content?.requestId === requestId,
        )?.content,
      `search ${requestId}`,
    );
  };

  return {
    dir,
    filePath,
    uri,
    panel,
    opens,
    search,
    cleanup: () => {
      panel.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("fileChange: the real provider chain clears search cache and sends a fresh open", async () => {
  const h = await openFixture();
  try {
    const first = await h.search(1, "needle");
    assert.deepEqual(first.rows, [0], "the first search reads the initial file");

    writeFileSync(h.filePath, parquetBytes(["new-a", "new-b", "new-needle"]));
    for (const watcher of fakeVscode.fakeVscodeState.watchers) watcher.watcher.fire(h.uri);
    assert.equal(h.opens().length, 1, "the reopen is debounced, not sent synchronously");

    const second = await h.search(2, "needle");
    assert.deepEqual(
      second.rows,
      [2],
      "the search memo is cleared immediately, before the debounced reopen is sent",
    );

    const reloaded = await waitFor(
      () => (h.opens().length >= 2 ? h.opens()[1] : undefined),
      "a second open after the external write",
    );
    assert.equal(reloaded.content?.documentCacheId, buildDocumentCacheId(h.uri as never));

    h.panel.receive({ type: "parquetReloaded" });
    await sleep(0);
    assert.deepEqual(fakeVscode.fakeVscodeState.statusMessages.at(-1), {
      text: "Parquet reloaded",
      timeout: 2_000,
    });
  } finally {
    h.cleanup();
  }
});

test("fileChange: rapid writes coalesce into one debounced reopen", async () => {
  const h = await openFixture();
  try {
    writeFileSync(h.filePath, parquetBytes(["new-needle"]));
    for (let index = 0; index < 4; index++) {
      for (const watcher of fakeVscode.fakeVscodeState.watchers) watcher.watcher.fire(h.uri);
      await sleep(25);
    }

    await waitFor(() => h.opens().length >= 2, "the reload open");
    await sleep(400);
    assert.equal(
      h.opens().length,
      2,
      "a burst of fileChange events must produce exactly one reopen, not one per event",
    );
  } finally {
    h.cleanup();
  }
});

test("fileChange: a superseded send cannot emit an older open", async () => {
  const h = await openFixture();
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    fakeVscode.fakeVscodeState.statDelays.set(h.filePath, gate);
    writeFileSync(h.filePath, parquetBytes(["first-reload"]));
    for (const watcher of fakeVscode.fakeVscodeState.watchers) watcher.watcher.fire(h.uri);
    const statsFor = () =>
      fakeVscode.fakeVscodeState.statCalls.filter((path) => path === h.filePath).length;
    await waitFor(() => (statsFor() >= 1 ? statsFor() : undefined), "the first reload send");

    writeFileSync(h.filePath, parquetBytes(["second-reload"]));
    for (const watcher of fakeVscode.fakeVscodeState.watchers) watcher.watcher.fire(h.uri);
    await waitFor(() => (statsFor() >= 2 ? statsFor() : undefined), "the second reload send");
    assert.equal(h.opens().length, 1, "both sends are waiting on the delayed stat");

    release();
    await waitFor(() => h.opens().length >= 2, "the newer reload open");
    await sleep(80);
    assert.equal(
      h.opens().length,
      2,
      "only the newest generation may emit an open after both reads finish",
    );
  } finally {
    release();
    fakeVscode.fakeVscodeState.statDelays.delete(h.filePath);
    h.cleanup();
  }
});

test("fileChange: init (Retry) cancels a pending debounced reopen", async () => {
  const h = await openFixture();
  try {
    writeFileSync(h.filePath, parquetBytes(["retry-needle"]));
    for (const watcher of fakeVscode.fakeVscodeState.watchers) watcher.watcher.fire(h.uri);
    h.panel.receive({ type: "init" });
    await waitFor(() => h.opens().length >= 2, "the retry open");
    await sleep(300);
    assert.equal(h.opens().length, 2, "the pending reload timer must not send a duplicate open");
  } finally {
    h.cleanup();
  }
});
