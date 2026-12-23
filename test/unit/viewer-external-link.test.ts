import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
const { activateJsonPreview } = await import("@/provider/jsonPreview");
const { ReactApp } = await import("@/common/reactApp");
ReactApp.view = async () => {};
type ProviderDocument = Awaited<
  ReturnType<InstanceType<typeof JsonlViewerProvider>["openCustomDocument"]>
>;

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

const openedUrls = () => vscodeMock.openExternalCalls.map((uri) => uri.toString());

test("jsonl viewer: the bound openExternal handler revalidates and calls the host opener", async () => {
  vscodeMock.reset();
  const root = mkdtempSync(join(tmpdir(), "jsonl-external-link-"));
  const path = join(root, "log.jsonl");
  writeFileSync(path, '{"link":"https://example.com"}\n');
  const uri = Uri.file(path);
  let document: ProviderDocument | undefined;
  let panel: MockWebviewPanel | undefined;
  try {
    const provider = new JsonlViewerProvider(contextFor(root));
    document = await provider.openCustomDocument(uri);
    panel = createWebviewPanelMock();
    await provider.resolveCustomEditor(document, panel as unknown as WebviewPanel);

    panel.receive({ type: "openExternal", content: "  HTTPS://example.com/a b  " });
    await waitFor(
      () => vscodeMock.openExternalCalls.length === 1,
      "the host opener was not called",
    );
    assert.deepEqual(openedUrls(), ["https://example.com/a%20b"]);
    assert.ok(vscodeMock.openExternalCalls[0] instanceof Uri);

    panel.receive({ type: "openExternal", content: "javascript:alert(1)" });
    panel.receive({ type: "openExternal", content: "file:///C:/Windows/win.ini" });
    panel.receive({ type: "openExternal", content: "https://user:pass@example.com/" });
    panel.receive({ type: "openExternal", content: null });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(vscodeMock.openExternalCalls.length, 1, "unsafe URLs must stay blocked");
  } finally {
    vscodeMock.reset();
    panel?.dispose();
    document?.dispose();
    rmSync(root, { recursive: true, force: true });
  }
});

test("json preview: the bound openExternal handler revalidates and calls the host opener", async () => {
  vscodeMock.reset();
  const root = mkdtempSync(join(tmpdir(), "json-preview-external-link-"));
  const path = join(root, "data.json");
  writeFileSync(path, '[{"link":"https://example.com/docs"}]');
  const uri = Uri.file(path);
  try {
    const context = contextFor(root);
    activateJsonPreview(context);
    const open = vscodeMock.commands.get("GaussAA.office.previewJson");
    assert.ok(open, "activating JSON preview did not register its command");
    await open(uri);
    const panel = vscodeMock.panels.at(-1);
    assert.ok(panel, "opening the JSON preview did not create a panel");

    panel.receive({ type: "openExternal", content: " https://example.com/a b " });
    await waitFor(
      () => vscodeMock.openExternalCalls.length === 1,
      "the host opener was not called",
    );
    assert.deepEqual(openedUrls(), ["https://example.com/a%20b"]);
    assert.ok(vscodeMock.openExternalCalls[0] instanceof Uri);

    panel.receive({ type: "openExternal", content: "javascript:alert(1)" });
    panel.receive({ type: "openExternal", content: "vscode://settings" });
    panel.receive({ type: "openExternal", content: "https://user:pass@example.com/" });
    panel.receive({ type: "openExternal", content: 42 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(vscodeMock.openExternalCalls.length, 1, "unsafe URLs must stay blocked");
  } finally {
    vscodeMock.reset();
    rmSync(root, { recursive: true, force: true });
  }
});
