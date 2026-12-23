import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionContext, WebviewPanel } from "vscode";
import {
  createWebviewPanelMock,
  Uri,
  vscodeMock,
  type MockWebviewPanel,
} from "./helpers/vscodeMock";

const mockModuleUrl = new URL("./helpers/vscodeMock.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") return { url: mockModuleUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const { JsonlViewerProvider } = await import("@/provider/jsonlViewerProvider");
const { ReactApp } = await import("@/common/reactApp");
ReactApp.view = async () => {};
type ProviderDocument = Awaited<
  ReturnType<InstanceType<typeof JsonlViewerProvider>["openCustomDocument"]>
>;

const lines = (count: number): string =>
  Array.from({ length: count }, (_, index) => JSON.stringify({ id: index })).join("\n");

function contextFor(root: string): ExtensionContext {
  return {
    globalStorageUri: Uri.file(join(root, "storage")),
    extensionUri: Uri.file(root),
    extensionPath: root,
    subscriptions: [],
  } as unknown as ExtensionContext;
}

async function waitFor(predicate: () => boolean, message: string, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const tick = (ms = 30) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function infos(panel: MockWebviewPanel) {
  return panel.messages
    .filter((message) => message.type === "jsonlInfo")
    .map((message) => message.content);
}

function cacheFiles(root: string): string[] {
  try {
    return readdirSync(join(root, "storage", "jsonl-index")).filter(
      (name) => name.endsWith(".bin") || name.endsWith(".json"),
    );
  } catch {
    return [];
  }
}

test("jsonl provider: clear during an in-flight open drops the old task and the next reload builds fresh", async () => {
  vscodeMock.reset();
  const root = mkdtempSync(join(tmpdir(), "jsonl-provider-clear-"));
  const path = join(root, "log.jsonl");
  writeFileSync(path, lines(2));
  const uri = Uri.file(path);
  let document: ProviderDocument | undefined;
  let panel: MockWebviewPanel | undefined;
  let secondDocument: ProviderDocument | undefined;
  let secondPanel: MockWebviewPanel | undefined;
  try {
    const provider = new JsonlViewerProvider(contextFor(root));
    document = await provider.openCustomDocument(uri);
    panel = createWebviewPanelMock();
    await provider.resolveCustomEditor(document, panel as unknown as WebviewPanel);
    const originalStat = vscodeMock.stat;
    let statCalls = 0;
    let releaseFirst!: () => void;
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    vscodeMock.stat = async (target) => {
      const call = ++statCalls;
      if (call === 1) {
        markEntered();
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return await originalStat(target);
    };

    panel.receive({ type: "init", content: { requestId: 1 } });
    await entered;
    await provider.clearJsonlCaches();
    assert.ok(
      panel.messages.some((message) => message.type === "clearJsonlCache"),
      "the open view was told to clear its cache",
    );

    releaseFirst();
    await tick(60);
    assert.deepEqual(infos(panel!), [], "the invalidated open must not emit stale info or error");
    assert.deepEqual(cacheFiles(root), [], "the old task must not write the cleared index back");

    panel.receive({ type: "jsonlReload", content: { requestId: 2 } });
    await waitFor(
      () => infos(panel!).some((info) => info.requestId === 2),
      "the reload after clear never announced its fresh index",
    );
    assert.equal(infos(panel!).find((info) => info.requestId === 2)?.lineCount, 2);
    assert.ok(cacheFiles(root).length > 0, "the fresh index was stored under the new epoch");

    const secondProvider = new JsonlViewerProvider(contextFor(root));
    secondDocument = await secondProvider.openCustomDocument(uri);
    secondPanel = createWebviewPanelMock();
    await secondProvider.resolveCustomEditor(
      secondDocument,
      secondPanel as unknown as WebviewPanel,
    );
    secondPanel.receive({ type: "init", content: { requestId: 3 } });
    await waitFor(
      () => infos(secondPanel!).some((info) => info.requestId === 3),
      "the second provider never answered init",
    );
    assert.equal(
      infos(secondPanel!).find((info) => info.requestId === 3)?.lineCount,
      2,
      "the cache left on disk must be the fresh index, not the stale task's",
    );
  } finally {
    vscodeMock.reset();
    panel?.dispose();
    document?.dispose();
    secondPanel?.dispose();
    secondDocument?.dispose();
    await tick(20);
    rmSync(root, { recursive: true, force: true });
  }
});

test("jsonl provider: a newer reload supersedes the in-flight reload and only the newer result is announced", async () => {
  vscodeMock.reset();
  const root = mkdtempSync(join(tmpdir(), "jsonl-provider-reload-"));
  const path = join(root, "log.jsonl");
  writeFileSync(path, lines(2));
  const uri = Uri.file(path);
  let document: ProviderDocument | undefined;
  let panel: MockWebviewPanel | undefined;
  try {
    const provider = new JsonlViewerProvider(contextFor(root));
    document = await provider.openCustomDocument(uri);
    panel = createWebviewPanelMock();
    await provider.resolveCustomEditor(document, panel as unknown as WebviewPanel);
    panel.receive({ type: "init", content: { requestId: 1 } });
    await waitFor(
      () => infos(panel!).some((info) => info.requestId === 1),
      "the initial open never finished",
    );
    assert.equal(infos(panel).find((info) => info.requestId === 1)?.lineCount, 2);

    writeFileSync(path, lines(7));
    const originalStat = vscodeMock.stat;
    let statCalls = 0;
    let releaseFirst!: () => void;
    let markEntered!: () => void;
    const entered = new Promise<void>((resolve) => {
      markEntered = resolve;
    });
    vscodeMock.stat = async (target) => {
      const call = ++statCalls;
      if (call === 1) {
        markEntered();
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return await originalStat(target);
    };

    panel.receive({ type: "jsonlReload", content: { requestId: 2 } });
    await entered;
    panel.receive({ type: "jsonlReload", content: { requestId: 3 } });
    try {
      await waitFor(
        () => statCalls >= 2,
        "the newer reload joined the older in-flight operation",
        400,
      );
    } finally {
      releaseFirst();
    }
    await waitFor(
      () => infos(panel!).some((info) => info.requestId === 3),
      "the newer reload never announced its index",
    );
    await tick(60);

    const allInfos = infos(panel!);
    assert.equal(
      allInfos.filter((info) => info.requestId === 2).length,
      0,
      "the superseded reload must not announce stale info",
    );
    assert.equal(allInfos.filter((info) => info.requestId === 3).length, 1);
    assert.equal(allInfos.find((info) => info.requestId === 3)?.lineCount, 7);

    panel.receive({ type: "jsonlIndex", content: { requestId: 9, start: 0, end: 10 } });
    await waitFor(
      () =>
        panel!.messages.some(
          (message) => message.type === "jsonlEntries" && message.content?.requestId === 9,
        ),
      "the reloaded session never answered a range request",
    );
    const entriesMessage = panel!.messages.find(
      (message) => message.type === "jsonlEntries" && message.content?.requestId === 9,
    );
    assert.equal(entriesMessage?.content.entries.length, 7);
  } finally {
    vscodeMock.reset();
    panel?.dispose();
    document?.dispose();
    await tick(20);
    rmSync(root, { recursive: true, force: true });
  }
});
