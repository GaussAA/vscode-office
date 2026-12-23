import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ExtensionContext } from "vscode";
import { Uri, vscodeMock } from "./helpers/vscodeMock";

const mockModuleUrl = new URL("./helpers/vscodeMock.ts", import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "vscode") return { url: mockModuleUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});

const { activateJsonPreview } = await import("@/provider/jsonPreview");
const { ReactApp } = await import("@/common/reactApp");
ReactApp.view = async () => {};

function contextFor(root: string): ExtensionContext {
  return {
    globalStorageUri: Uri.file(join(root, "storage")),
    extensionUri: Uri.file(root),
    extensionPath: root,
    subscriptions: [],
  } as unknown as ExtensionContext;
}

function cacheFiles(root: string): string[] {
  try {
    return readdirSync(join(root, "storage", "json-preview-index")).filter(
      (name) => name.endsWith(".bin") || name.endsWith(".json"),
    );
  } catch {
    return [];
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

test("json preview provider: a stat change during the read never stores ranges under the new fingerprint", async () => {
  vscodeMock.reset();
  const root = mkdtempSync(join(tmpdir(), "json-preview-provider-stat-"));
  const path = join(root, "data.json");
  const oldText = '[{"v":"old"},{"v":"old2"}]';
  writeFileSync(path, oldText);
  const uri = Uri.file(path);
  let statCalls = 0;
  vscodeMock.stat = async (target) => {
    const call = ++statCalls;
    if (call === 1) return { size: oldText.length, mtime: 100 };
    return { size: oldText.length, mtime: 200 };
  };
  vscodeMock.readFile = async () => new TextEncoder().encode(oldText);
  try {
    activateJsonPreview(contextFor(root));
    const open = vscodeMock.commands.get("GaussAA.office.previewJson");
    assert.ok(open);
    await open(uri);
    await settle();
    assert.equal(statCalls, 2, "the provider checked stat before and after the read");
    assert.deepEqual(cacheFiles(root), [], "unstable text must not be written to the range cache");
  } finally {
    vscodeMock.reset();
    rmSync(root, { recursive: true, force: true });
  }
});

test("json preview provider: a clean editor buffer does not touch the disk cache or stat", async () => {
  vscodeMock.reset();
  const root = mkdtempSync(join(tmpdir(), "json-preview-provider-buffer-"));
  const path = join(root, "data.json");
  writeFileSync(path, '[{"v":"disk"}]');
  const uri = Uri.file(path);
  const originalStat = vscodeMock.stat;
  let statCalls = 0;
  let readCalls = 0;
  vscodeMock.stat = async (target) => {
    statCalls++;
    return await originalStat(target);
  };
  vscodeMock.readFile = async () => {
    readCalls++;
    return new TextEncoder().encode('[{"v":"disk"}]');
  };
  vscodeMock.textDocuments = [
    {
      uri,
      isDirty: false,
      getText: () => '[{"v":"clean buffer"}]',
    },
  ];
  try {
    activateJsonPreview(contextFor(root));
    const open = vscodeMock.commands.get("GaussAA.office.previewJson");
    assert.ok(open);
    await open(uri);
    await settle();
    assert.equal(statCalls, 0, "a clean buffer is not a disk snapshot");
    assert.equal(readCalls, 0, "the disk must not be read when the buffer wins");
    assert.deepEqual(cacheFiles(root), [], "buffer ranges must not be cached as disk bytes");
    const panel = vscodeMock.panels.at(-1);
    assert.ok(panel);
    panel.receive({ type: "init" });
    const info = panel.messages.find((message) => message.type === "jsonInfo")?.content;
    assert.equal(info?.fromBuffer, false);
    assert.equal(info?.rootKind, "array");
  } finally {
    vscodeMock.reset();
    rmSync(root, { recursive: true, force: true });
  }
});
