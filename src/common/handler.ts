import * as vscode from "vscode";
import { SimpleEventEmitter } from "./simpleEventEmitter";
import { WebviewPanel } from "vscode";
import { Output } from "./Output";

export class Handler {
  private isEnd = false;
  constructor(
    public panel: WebviewPanel,
    private eventEmitter: SimpleEventEmitter,
  ) {}

  /**
   * True once the panel has been disposed. Async work started from a resolver can
   * outlive its panel; touching `webview.html` afterwards throws, and a fire-and-forget
   * caller turns that into an unhandled rejection rather than a visible failure.
   */
  get disposed(): boolean {
    return this.isEnd === true;
  }

  on(event: string, callback: (content: any) => unknown): this {
    // Events are a multicast bus: independent listeners must all run. Replacing the first
    // listener made a later `fileChange` cleanup silently drop the reload registered by
    // `handleCommonEvent`, so external edits stopped reaching the webview.
    this.eventEmitter.on(event, async (content: any) => {
      try {
        await callback(content);
      } catch (error) {
        Output.debug(error);
        vscode.window.showErrorMessage(error instanceof Error ? error.message : String(error));
      }
    });
    return this;
  }

  emit(event: string, content?: any) {
    if (this.isEnd) return this;
    this.panel.webview.postMessage({ type: event, content });
    return this;
  }

  public static bind(panel: WebviewPanel, uri: vscode.Uri): Handler {
    const eventEmitter = new SimpleEventEmitter();

    const fileWatcher = Handler.createFileWatcher(uri);
    fileWatcher?.onDidChange((e) => {
      eventEmitter.emit("fileChange", e);
    });

    const handle = new Handler(panel, eventEmitter);
    panel.onDidDispose(() => {
      handle.isEnd = true;
      fileWatcher?.dispose();
      eventEmitter.emit("dispose");
    });

    // bind from webview
    panel.webview.onDidReceiveMessage((message) => {
      eventEmitter.emit(message.type, message.content);
    });
    return handle;
  }

  private static createFileWatcher(uri: vscode.Uri): vscode.FileSystemWatcher | undefined {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) {
      const relativePath = vscode.workspace.asRelativePath(uri, false);
      return vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, relativePath),
      );
    }
    if (uri.scheme === "file") {
      // An absolute `fsPath` is not a portable VS Code glob: on Windows its backslashes are
      // escape characters, so the watcher silently never matches a file outside every
      // workspace folder. A RelativePattern rooted at the parent directory is valid on both
      // platforms and still watches exactly the one document.
      const parent = vscode.Uri.joinPath(uri, "..");
      const name = uri.path.split("/").pop() ?? "";
      if (name) {
        return vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(parent, name));
      }
      return undefined;
    }
    return undefined;
  }
}
