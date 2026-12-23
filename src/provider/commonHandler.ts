import * as vscode from "vscode";
import { Handler } from "@/common/handler";
import { normalizeExternalUrl } from "@/common/externalLink";
import { Uri } from "vscode";
import {
  emitFileOfficeOpen,
  emitVirtualOfficeOpen,
  isVirtualUri,
} from "@/provider/handlers/officeContent";

/** A write often emits several watcher events; wait for a quiet gap before reopening. */
const FILE_CHANGE_DEBOUNCE_MS = 150;

/**
 * The messages every viewer answers the same way: lifecycle, the escape hatches, and the
 * external-link filter.
 *
 * @param clearCache set by Clear cache when it ran with no panel of this viewer open; the
 * first open carries the one-shot flag so the webview can drop stale stored state.
 */
export function handleCommonEvent(
  uri: Uri,
  handler: Handler,
  options: { clearCache?: boolean } = {},
) {
  // One-shot: the first successful open may clear; a later fileChange must not clear again.
  let clearCache = options.clearCache === true;
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  /** Bumped for every send; a slow older send must not emit an `open` after a newer one. */
  let sendGeneration = 0;

  const send = async () => {
    if (reloadTimer !== undefined) {
      clearTimeout(reloadTimer);
      reloadTimer = undefined;
    }
    const generation = ++sendGeneration;
    const sendClear = clearCache;
    clearCache = false;
    // `officeContent` only calls `emit`; drop a late emit from a superseded read instead of
    // letting it overwrite the newer `open` payload (relevant for virtual documents, where the
    // host reads the whole file before emitting).
    const guarded = new Proxy(handler, {
      get(target, property) {
        if (property === "emit") {
          return (type: string, payload?: unknown) => {
            if (generation !== sendGeneration) return target;
            return target.emit(type, payload);
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    if (isVirtualUri(uri)) {
      await emitVirtualOfficeOpen(guarded, uri, { clearCache: sendClear });
      return;
    }
    await emitFileOfficeOpen(guarded, uri, handler.panel.webview, { clearCache: sendClear });
  };
  const scheduleReload = () => {
    if (reloadTimer !== undefined) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = undefined;
      void send();
    }, FILE_CHANGE_DEBOUNCE_MS);
  };
  const events = handler.on("editInVSCode", (full: boolean) => {
    const side = full ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside;
    vscode.commands.executeCommand("vscode.openWith", uri, "default", side);
  });
  events
    .on("init", () => {
      void send();
    })
    .on("fileChange", () => {
      scheduleReload();
    })
    .on("openForce", async () => {
      // The webview's size guard said "open anyway". A `file:` document is fetched by the
      // webview itself, so only a virtual one needs the host to read it again — this time
      // without the guard.
      if (isVirtualUri(uri)) {
        await emitVirtualOfficeOpen(handler, uri, { force: true });
      }
    })
    .on("developerTool", () => vscode.commands.executeCommand("workbench.action.toggleDevTools"))
    .on("revealFile", async () => {
      // The one exit a broken file actually has. A virtual document has nothing to reveal, and
      // the command rejects for it — say so instead of failing silently behind the error pane.
      try {
        await vscode.commands.executeCommand("revealFileInOS", uri);
      } catch {
        void vscode.window.showWarningMessage("This file has no location in the file explorer.");
      }
    })

    .on("openExternal", (url: string) => {
      // The webview is not trusted. Re-validate at the only place that can actually ask the
      // operating system to open something: http(s) only, no userinfo, no control characters.
      const safe = normalizeExternalUrl(url);
      if (safe) {
        void vscode.env.openExternal(vscode.Uri.parse(safe));
      }
    })
    // The file watcher and the message channel belong to `Handler.bind`, which closes them when
    // the panel is disposed. Nothing is kept per document here, so this only keeps the event
    // name documented for anyone adding per-document state later.
    .on("dispose", () => {
      if (reloadTimer !== undefined) {
        clearTimeout(reloadTimer);
        reloadTimer = undefined;
      }
      sendGeneration += 1;
    });
}
