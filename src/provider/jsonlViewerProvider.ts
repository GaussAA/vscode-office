import type { FileFingerprint } from "@/common/fileFingerprint";
import type { CustomEditorOptions } from "@/common/customEditorOptions";
import * as vscode from "vscode";
import path from "node:path";
import { Handler } from "@/common/handler";
import { ReactApp } from "@/common/reactApp";
import { getExtensionResourceRoots } from "@/common/extensionResource";
import { buildDocumentCacheId } from "@/provider/handlers/officeContent";
import { JsonlIndexCache } from "@/service/jsonlIndexCache";
import type { JsonlSession } from "@/service/jsonlSession";
import { registerDataViewerCacheClearer } from "@/service/dataViewerCacheClear";
import { openDocumentSource } from "./documentSource";
import { createJsonlHandlers, type ReopenOptions } from "./jsonlHandlers";
import { JsonlSessionLoader } from "./jsonlSessionLoader";
import { MediaSaveHost } from "./mediaSaveHost";
import { bindOpenExternal } from "./openExternalHandler";

class JsonlDocument implements vscode.CustomDocument {
  /** Source opened but not yet indexed; consumed by the first openSession call. */
  public pendingSource: ReturnType<typeof openDocumentSource> | null = null;
  /** Signals to the indexing task that the document was closed. */
  public cancelToken = { cancelled: false };
  public session: JsonlSession | null = null;

  constructor(public readonly uri: vscode.Uri) {}

  dispose(): void {
    this.cancelToken.cancelled = true;
    if (this.pendingSource) {
      void this.pendingSource.then((source) => source.close?.());
      this.pendingSource = null;
    }
    this.session?.dispose();
  }
}

/**
 * JSONL viewer: one line is one self-describing JSON document, so the preview
 * surface is a two-pane layout — a directory of entries on the left, the full
 * tree of the selected entry on the right. Never a table: heterogeneous keys
 * would force a schema that does not exist.
 */
export class JsonlViewerProvider implements vscode.CustomReadonlyEditorProvider<JsonlDocument> {
  private readonly indexCache: JsonlIndexCache;
  /** Owns in-flight indexing, cache-epoch checks and replacement by newer reloads. */
  private readonly sessions: JsonlSessionLoader<JsonlDocument>;
  /** Open JSONL panels, for the unified Clear cache broadcast. */
  private readonly panels = new Set<Handler>();
  /** Shared chunked Save As host, keyed by panel handler. */
  private readonly mediaSaves = new MediaSaveHost();
  private clearPending = false;

  constructor(private context: vscode.ExtensionContext) {
    this.indexCache = new JsonlIndexCache(
      path.join(context.globalStorageUri.fsPath, "jsonl-index"),
    );
    this.sessions = new JsonlSessionLoader({
      cache: this.indexCache,
      fingerprint: (document) => this.fingerprint(document.uri),
      openSource: (document) => {
        const pending = document.pendingSource;
        document.pendingSource = null;
        return pending ?? openDocumentSource(document.uri);
      },
    });
    registerDataViewerCacheClearer(() => this.clearJsonlCaches());
  }

  bindCustomEditor(viewOption: CustomEditorOptions) {
    return vscode.window.registerCustomEditorProvider("GaussAA.jsonlViewer", this, viewOption);
  }

  async openCustomDocument(uri: vscode.Uri): Promise<JsonlDocument> {
    const document = new JsonlDocument(uri);
    // Only open the source; indexing happens lazily in resolveCustomEditor.
    document.pendingSource = openDocumentSource(uri);
    return document;
  }

  /** Load the cached line index when the file identity matches; build and store on a miss. */
  private openSession(document: JsonlDocument, options?: ReopenOptions): Promise<JsonlSession> {
    return this.sessions.open(document, {
      replace: options?.replace,
      onProgress: options?.onProgress,
      cancel: document.cancelToken,
    });
  }

  private async fingerprint(uri: vscode.Uri): Promise<FileFingerprint | null> {
    if (uri.scheme !== "file") return null;
    try {
      const stat = await vscode.workspace.fs.stat(uri);
      return {
        key: buildDocumentCacheId(uri),
        size: stat.size,
        mtimeMs: stat.mtime,
        ctimeMs: stat.ctime,
      };
    } catch {
      return null;
    }
  }

  /** Clear the disk indexes and every open JSONL view; closed views consume a one-shot. */
  async clearJsonlCaches(): Promise<void> {
    await this.sessions.clearCaches();
    const active = [...this.panels].filter((handler) => !handler.disposed);
    for (const handler of active) handler.emit("clearJsonlCache");
    if (active.length === 0) this.clearPending = true;
  }

  private consumeClear(): boolean {
    if (!this.clearPending) return false;
    this.clearPending = false;
    return true;
  }

  async resolveCustomEditor(
    document: JsonlDocument,
    webviewPanel: vscode.WebviewPanel,
  ): Promise<void> {
    const webview = webviewPanel.webview;
    const folderPath = vscode.Uri.joinPath(document.uri, "..");
    webview.options = {
      enableScripts: true,
      localResourceRoots: [...getExtensionResourceRoots(this.context), folderPath],
    };

    const handler = Handler.bind(webviewPanel, document.uri);
    bindOpenExternal(handler, (url) => vscode.env.openExternal(vscode.Uri.parse(url)));
    // Always the current session: a reload replaces it.
    const current = () => document.session;

    const handlers = createJsonlHandlers({
      session: current,
      reopen: async (options) => {
        const previous = current();
        const next = await this.openSession(document, options);
        if (document.cancelToken.cancelled) {
          next.dispose();
          return;
        }
        document.session = next;
        previous?.dispose();
      },
      emit: (type, payload) => handler.emit(type, payload),
      info: () => ({
        fileName: document.uri.path.split("/").pop() ?? document.uri.fsPath,
        cacheId: buildDocumentCacheId(document.uri),
        lineCount: current()?.lineCount ?? 0,
        byteSize: current()?.byteSize ?? 0,
        ...(this.consumeClear() ? { clearCache: true } : {}),
      }),
    });

    this.panels.add(handler);
    webviewPanel.onDidDispose(() => {
      this.panels.delete(handler);
      this.mediaSaves.dispose(handler);
    });

    handler
      .on("init", (request) => handlers.init(request))
      .on("jsonlReload", (request) => handlers.reload(request))
      .on("fileChange", () => handlers.reload())
      .on("jsonlIndex", (request) => handlers.index(request))
      .on("jsonlEntry", (request) => handlers.entry(request))
      .on("jsonlSearch", (request) => handlers.search(request))
      .on("jsonlSearchCancel", (request) => handlers.cancelSearch(request))
      .on("mediaSave", (request) => this.mediaSaves.begin(request, handler))
      .on("mediaSaveChunk", (chunk) => this.mediaSaves.chunk(chunk, handler, document.uri));

    await ReactApp.view(webview, { route: "jsonl" });
  }
}
