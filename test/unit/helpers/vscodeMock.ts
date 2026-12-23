/**
 * Minimal in-process `vscode` module for unit tests of provider wiring.
 *
 * Tests resolve the bare `vscode` specifier to this file with `module.registerHooks` before
 * dynamically importing a provider. Only the surface those providers touch is implemented;
 * file stat/read go through the real temp file on disk so path and cache behaviour stay real.
 */
import { promises as fsp } from "node:fs";
import { posix } from "node:path";

export class Uri {
  public readonly authority = "";
  public readonly query = "";
  public readonly fragment = "";

  constructor(
    public readonly scheme: string,
    public readonly path: string,
    public readonly fsPath: string,
    private readonly raw?: string,
  ) {}

  static file(fsPath: string): Uri {
    const normalized = fsPath.replace(/\\/g, "/");
    const path = normalized.startsWith("/") ? normalized : `/${normalized}`;
    return new Uri("file", path, fsPath);
  }

  static parse(value: string): Uri {
    try {
      const url = new URL(value);
      return new Uri(
        url.protocol.slice(0, -1),
        decodeURIComponent(url.pathname),
        url.pathname,
        value,
      );
    } catch {
      return new Uri("unknown", value, value, value);
    }
  }

  static joinPath(base: Uri, ...segments: string[]): Uri {
    const normalized =
      posix.normalize([base.path, ...segments].join("/")).replace(/\/$/, "") || "/";
    return new Uri(base.scheme, normalized, normalized, `${base.scheme}://${normalized}`);
  }

  with(change: {
    scheme?: string;
    authority?: string;
    path?: string;
    query?: string;
    fragment?: string;
  }): Uri {
    return new Uri(change.scheme ?? this.scheme, change.path ?? this.path, this.fsPath, this.raw);
  }

  toJSON(): { scheme: string; authority: string; path: string; query: string; fragment: string } {
    return {
      scheme: this.scheme,
      authority: this.authority,
      path: this.path,
      query: this.query,
      fragment: this.fragment,
    };
  }

  toString(): string {
    if (this.raw !== undefined) return this.raw;
    return this.scheme === "file" ? `file://${this.path}` : `${this.scheme}:${this.path}`;
  }
}

export class WebviewPanel {}

export class ExtensionContext {}

export const FilePermission = { Readonly: 1 };
export const ExtensionMode = { Production: 1, Development: 2, Test: 3 };
export const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2 };

export class RelativePattern {
  constructor(
    public readonly base: unknown,
    public readonly pattern: string,
  ) {}
}

export interface MockMessage {
  type: string;
  content?: any;
}

export interface MockWebview {
  html: string;
  options: Record<string, unknown>;
  cspSource: string;
  asWebviewUri(uri: Uri): Uri;
  postMessage(message: MockMessage): Promise<boolean>;
  onDidReceiveMessage(listener: (message: MockMessage) => void): { dispose(): void };
}

export interface MockWebviewPanel {
  webview: MockWebview;
  messages: MockMessage[];
  disposed: boolean;
  onDidDispose(listener: () => void): { dispose(): void };
  receive(message: MockMessage): void;
  dispose(): void;
}

export function createWebviewPanelMock(): MockWebviewPanel {
  const messageListeners = new Set<(message: MockMessage) => void>();
  const disposeListeners = new Set<() => void>();
  const panel: MockWebviewPanel = {
    messages: [],
    disposed: false,
    webview: {
      html: "",
      options: {},
      cspSource: "vscode-webview://mock",
      asWebviewUri: (uri: Uri) => uri,
      postMessage: async (message: MockMessage) => {
        panel.messages.push(message);
        return true;
      },
      onDidReceiveMessage: (listener) => {
        messageListeners.add(listener);
        return { dispose: () => messageListeners.delete(listener) };
      },
    },
    onDidDispose: (listener) => {
      disposeListeners.add(listener);
      return { dispose: () => disposeListeners.delete(listener) };
    },
    receive: (message) => {
      for (const listener of Array.from(messageListeners)) listener(message);
    },
    dispose: () => {
      if (panel.disposed) return;
      panel.disposed = true;
      for (const listener of Array.from(disposeListeners)) listener();
      messageListeners.clear();
      disposeListeners.clear();
    },
  };
  return panel;
}

export interface MockTextDocument {
  uri: Uri;
  getText(): string;
  isDirty: boolean;
}

interface StatResult {
  size: number;
  mtime?: number;
}

const defaultStat = async (uri: Uri): Promise<StatResult> => {
  const stat = await fsp.stat(uri.fsPath);
  return { size: stat.size, mtime: stat.mtimeMs };
};

const defaultReadFile = async (uri: Uri): Promise<Uint8Array> =>
  new Uint8Array(await fsp.readFile(uri.fsPath));

export const vscodeMock = {
  openExternalCalls: [] as Uri[],
  errorMessages: [] as string[],
  textDocuments: [] as MockTextDocument[],
  panels: [] as MockWebviewPanel[],
  commands: new Map<string, (...args: any[]) => unknown>(),
  stat: defaultStat as (uri: Uri) => Promise<StatResult>,
  readFile: defaultReadFile as (uri: Uri) => Promise<Uint8Array>,
  async openExternal(uri: Uri): Promise<boolean> {
    this.openExternalCalls.push(uri);
    return true;
  },
  createWebviewPanel(
    _viewType: string,
    _title: string,
    _viewColumn?: unknown,
    _options?: unknown,
  ): MockWebviewPanel {
    const panel = createWebviewPanelMock();
    this.panels.push(panel);
    return panel;
  },
  reset(): void {
    for (const panel of this.panels) panel.dispose();
    this.openExternalCalls = [];
    this.errorMessages = [];
    this.textDocuments = [];
    this.panels = [];
    this.commands.clear();
    this.stat = defaultStat;
    this.readFile = defaultReadFile;
  },
};

export const workspace = {
  get textDocuments(): MockTextDocument[] {
    return vscodeMock.textDocuments;
  },
  fs: {
    stat: (uri: Uri) => vscodeMock.stat(uri),
    readFile: (uri: Uri) => vscodeMock.readFile(uri),
    writeFile: async (uri: Uri, bytes: Uint8Array) => {
      await fsp.writeFile(uri.fsPath, bytes);
    },
  },
  getWorkspaceFolder: (_uri: Uri) => undefined,
  createFileSystemWatcher: (_pattern: unknown) => ({
    onDidChange: (_listener: () => void) => ({ dispose: () => {} }),
    dispose: () => {},
  }),
  getConfiguration: (_section?: string) => ({
    get: (_key: string, fallback?: unknown) => fallback,
  }),
  asRelativePath: (uri: Uri) => uri.fsPath,
};

export const window = {
  createWebviewPanel: (viewType: string, title: string, viewColumn?: unknown, options?: unknown) =>
    vscodeMock.createWebviewPanel(viewType, title, viewColumn, options),
  showErrorMessage: async (message: string) => {
    vscodeMock.errorMessages.push(message);
    return undefined;
  },
  showTextDocument: async () => ({}),
  showSaveDialog: async () => undefined,
  showOpenDialog: async () => undefined,
  createOutputChannel: (_name?: string) => ({
    appendLine: () => {},
    show: () => {},
    dispose: () => {},
  }),
  get activeTextEditor() {
    return undefined;
  },
};

export const env = {
  language: "en",
  openExternal: (uri: Uri) => vscodeMock.openExternal(uri),
};

export const commands = {
  registerCommand: (id: string, callback: (...args: any[]) => unknown) => {
    vscodeMock.commands.set(id, callback);
    return {
      dispose: () => {
        if (vscodeMock.commands.get(id) === callback) vscodeMock.commands.delete(id);
      },
    };
  },
  executeCommand: async (id: string, ...args: any[]) => {
    const callback = vscodeMock.commands.get(id);
    return callback ? await callback(...args) : undefined;
  },
};
