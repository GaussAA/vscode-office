/// <reference types="mocha" />
/**
 * Real-host + real-webview proof for the two Stage 0 trust contracts:
 *
 * - a Parquet file overwritten on disk is re-read automatically, without a manual action,
 *   and the reader's current logical row survives the reload;
 * - a JSONL big integer reaches the webview tree and Copy value without being rounded.
 *
 * The webview is reached over Chromium's remote-debugging port (`webviewBridge.ts`), the same
 * channel hostCache.test.ts uses; the host is the real VS Code Extension Development Host.
 */
import * as assert from "node:assert";
import { promises as fsp } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { parquetWriteBuffer } from "hyparquet-writer";
import { sleep, waitFor, WebviewBridge } from "./webviewBridge";

const EXTENSION_ID = "GaussAA.office-viewer-plus";
const PARQUET_VIEW = "GaussAA.parquetViewer";
const JSONL_VIEW = "GaussAA.jsonlViewer";

function parquetBytes(columns: string[], rows: number): Uint8Array {
  const columnData: Parameters<typeof parquetWriteBuffer>[0]["columnData"] = columns.map(
    (name, position) =>
      position === 0
        ? {
            name,
            data: Int32Array.from({ length: rows }, (_, index) => index + 1),
            type: "INT32",
          }
        : {
            name,
            data: Array.from({ length: rows }, (_, index) => `${name}-${index}`),
            type: "STRING",
          },
  );
  return new Uint8Array(parquetWriteBuffer({ columnData }));
}

async function openViewer(uri: vscode.Uri, viewType: string): Promise<WebviewBridge> {
  const known = await WebviewBridge.knownTargetIds();
  await vscode.commands.executeCommand("vscode.openWith", uri, viewType);
  return WebviewBridge.attachToNewWebview(known);
}

/** Evaluate in the inner webview document; `win` and `doc` are available to the expression. */
function inWebview<T>(bridge: WebviewBridge, expression: string): Promise<T> {
  return bridge.evaluate<T>(`(() => {
    const win = document.querySelector('iframe')?.contentWindow;
    const doc = win?.document;
    if (!win || !doc) return null;
    return (${expression});
  })()`);
}

async function waitInWebview(
  bridge: WebviewBridge,
  expression: string,
  description: string,
  timeoutMs = 60000,
): Promise<void> {
  await waitFor(
    () => inWebview<boolean>(bridge, `Boolean(${expression})`),
    () => description,
    timeoutMs,
  );
}

async function closeActiveEditor(): Promise<void> {
  await vscode.commands.executeCommand("workbench.action.closeActiveEditor");
  await sleep(400);
}

describe("data trust (real VS Code host + real webview)", function () {
  let root: vscode.Uri;
  let directory: string;

  before(async () => {
    await vscode.extensions.getExtension(EXTENSION_ID)?.activate();
    // A temp file outside every workspace folder: opening a generated parquet file is a
    // first-class path, and Handler's absolute-file watcher has to deliver changes there too.
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), "office-viewer-data-trust-"));
    root = vscode.Uri.file(directory);
  });

  after(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await vscode.workspace.fs.delete(root, { recursive: true, useTrash: false });
  });

  afterEach(async () => {
    await vscode.commands.executeCommand("workbench.action.closeAllEditors");
    await sleep(300);
  });

  it("Parquet: an external overwrite reloads automatically and keeps the row position", async () => {
    const uri = vscode.Uri.joinPath(root, "reload.parquet");
    await vscode.workspace.fs.writeFile(uri, parquetBytes(["id", "name", "oldOnly"], 300));
    const bridge = await openViewer(uri, PARQUET_VIEW);
    try {
      await waitInWebview(
        bridge,
        `!!doc.querySelector('.parquet-viewer__list-item[data-column="oldOnly"]')`,
        "the initial Parquet schema never rendered",
      );
      await waitInWebview(
        bridge,
        `!!doc.querySelector('.parquet-viewer__row-jump input') && !!doc.querySelector('[data-row-jump-go]')`,
        "the row-jump control never rendered",
      );
      const initial = await inWebview<string | null>(
        bridge,
        `doc.querySelector('.parquet-viewer__pager-info')?.textContent ?? null`,
      );
      assert.ok(initial, "the pager did not render a row range");

      // Jump far enough that the current logical row is not on page 1. The antd InputNumber
      // owns its input, so drive the native value setter and then the explicit Go button.
      await inWebview<void>(
        bridge,
        `(() => {
          const input = doc.querySelector('.parquet-viewer__row-jump input');
          const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
          if (!input || !setter) return;
          input.focus();
          setter.call(input, '123');
          input.dispatchEvent(new win.Event('input', { bubbles: true }));
        })()`,
      );
      await sleep(100);
      await inWebview<void>(bridge, `doc.querySelector('[data-row-jump-go]')?.click()`);
      await waitInWebview(
        bridge,
        `(doc.querySelector('.parquet-viewer__pager-info')?.textContent ?? '') !== ${JSON.stringify(initial)}`,
        "jumping to row 123 never moved the pager",
      );
      const before = await inWebview<string | null>(
        bridge,
        `doc.querySelector('.parquet-viewer__pager-info')?.textContent ?? null`,
      );
      assert.ok(before && before !== initial, `pager did not move: ${String(before)}`);

      await vscode.workspace.fs.writeFile(uri, parquetBytes(["id", "name", "newOnly"], 300));
      await waitInWebview(
        bridge,
        `!!doc.querySelector('.parquet-viewer__list-item[data-column="newOnly"]')
          && !doc.querySelector('.parquet-viewer__list-item[data-column="oldOnly"]')`,
        "the Parquet webview did not auto-reload after the external overwrite",
      );
      await waitInWebview(
        bridge,
        `(doc.querySelector('.parquet-viewer__pager-info')?.textContent ?? '') === ${JSON.stringify(before)}`,
        `the reload lost the logical row: wanted ${before}`,
      );
    } finally {
      bridge.close();
      await closeActiveEditor();
    }
  });

  it("JSONL: a big integer reaches the tree and Copy value without rounding", async () => {
    const uri = vscode.Uri.joinPath(root, "big-integer.jsonl");
    const line = '{"id":9007199254740993,"note":"keep"}';
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(`${line}\n`));
    const bridge = await openViewer(uri, JSONL_VIEW);
    try {
      await waitInWebview(
        bridge,
        `(doc.querySelector('.jsonl-detail__tree')?.textContent ?? '').includes('9007199254740993')`,
        "the JSONL tree never showed the exact big integer",
      );
      const result = await inWebview<{ copied: string | null; error?: string }>(
        bridge,
        `(async () => {
          try {
            Object.defineProperty(win.navigator, 'clipboard', {
              configurable: true,
              value: { writeText: async (text) => { win.__copiedByTrustTest = text; } },
            });
          } catch (error) {
            return { copied: null, error: String(error) };
          }
          const button = [...doc.querySelectorAll('button')]
            .find((node) => !!node.querySelector('.anticon-copy'));
          if (!button) return { copied: null, error: 'no Copy value button' };
          button.dispatchEvent(new win.MouseEvent('click', { bubbles: true }));
          await new Promise((resolve) => setTimeout(resolve, 200));
          return { copied: win.__copiedByTrustTest ?? null };
        })()`,
      );
      assert.equal(
        result.copied,
        '{\n  "id": 9007199254740993,\n  "note": "keep"\n}',
        `Copy value changed the number (${result.error ?? "clipboard captured"})`,
      );
    } finally {
      bridge.close();
      await closeActiveEditor();
    }
  });
});
