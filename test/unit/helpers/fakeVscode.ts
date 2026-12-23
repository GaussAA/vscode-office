/**
 * Minimal `vscode` stand-in for unit tests that need the real provider composition without a
 * VS Code host. The module is resolved in place of `vscode` by the test that uses it.
 */
import { promises as fsp } from "node:fs";
import path from "node:path";

const posix = path.posix;

export class FakeUri {
  constructor(
    public readonly scheme: string,
    public readonly path: string,
    public readonly fsPath: string,
  ) {}

  toString(): string {
    return this.scheme === "file"
      ? `file:///${this.path.replace(/^\/+/, "")}`
      : `${this.scheme}:${this.path}`;
  }

  static file(fsPath: string): FakeUri {
    const normalized = path.normalize(fsPath);
    const uriPath = normalized.replaceAll("\\", "/");
    return new FakeUri("file", uriPath, normalized);
  }

  static parse(value: string): FakeUri {
    const match = /^([A-Za-z][\w+.-]*):\/\/(.*)$/.exec(value);
    if (!match) return FakeUri.file(value);
    const scheme = match[1];
    const decoded = decodeURIComponent(match[2].replace(/^\/+/, ""));
    return scheme === "file"
      ? FakeUri.file(process.platform === "win32" ? decoded.replaceAll("/", "\\") : `/${decoded}`)
      : new FakeUri(scheme, decoded, decoded);
  }

  static joinPath(base: FakeUri, ...segments: string[]): FakeUri {
    const joined = posix.normalize(posix.join(base.path, ...segments));
    if (base.scheme === "file") {
      const fsPath = process.platform === "win32" ? joined.replaceAll("/", "\\") : joined;
      return new FakeUri(base.scheme, joined, fsPath);
    }
    return new FakeUri(base.scheme, joined, joined);
  }
}

export interface FakeFileChangeWatcher {
  readonly pattern: unknown;
  readonly listeners: Array<(uri: FakeUri) => void>;
  onDidChange(callback: (uri: FakeUri) => void): { dispose(): void };
  dispose(): void;
  fire(uri: FakeUri): void;
}

interface FakeWatcherState {
  watcher: FakeFileChangeWatcher;
  disposed: boolean;
}

export const fakeVscodeState = {
  watchers: [] as FakeWatcherState[],
  postedOpenErrors: [] as string[],
  statusMessages: [] as Array<{ text: string; timeout: number | boolean | undefined }>,
  commands: [] as unknown[][],
  openedExternal: [] as string[],
  statDelays: new Map<string, Promise<void>>(),
  statCalls: [] as string[],
  readFileCalls: [] as string[],
};

const HTML =
  '<!doctype html><html><head><base href="/" /></head><body data-config="{{configs}}">{{csp}}</body></html>';

const encoder = new TextEncoder();

export const Uri = FakeUri;

export class RelativePattern {
  constructor(
    public readonly base: FakeUri | string,
    public readonly pattern: string,
  ) {}
}

export const FilePermission = { Readonly: 1 } as const;
export const ExtensionMode = { Production: 1, Development: 2, Test: 3 } as const;
export const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2 } as const;
export const version = "1.125.0";

export const workspace = {
  getWorkspaceFolder: (_uri: FakeUri) => undefined,
  asRelativePath: (uri: FakeUri) => uri.fsPath,
  createFileSystemWatcher: (pattern: unknown): FakeFileChangeWatcher => {
    const listeners: Array<(uri: FakeUri) => void> = [];
    const watcher: FakeFileChangeWatcher = {
      pattern,
      listeners,
      onDidChange(callback) {
        listeners.push(callback);
        return { dispose: () => {} };
      },
      dispose() {},
      fire(uri) {
        for (const listener of listeners) listener(uri);
      },
    };
    fakeVscodeState.watchers.push({ watcher, disposed: false });
    return watcher;
  },
  fs: {
    stat: async (uri: FakeUri) => {
      fakeVscodeState.statCalls.push(uri.fsPath);
      const delay = fakeVscodeState.statDelays.get(uri.fsPath);
      if (delay) await delay;
      const stat = await fsp.stat(uri.fsPath);
      return { size: stat.size, mtime: Math.floor(stat.mtimeMs), ctime: Math.floor(stat.ctimeMs) };
    },
    readFile: async (uri: FakeUri) => {
      fakeVscodeState.readFileCalls.push(uri.fsPath);
      if (uri.fsPath.replaceAll("\\", "/").endsWith("out/webview/index.html")) {
        return encoder.encode(HTML);
      }
      return new Uint8Array(await fsp.readFile(uri.fsPath));
    },
    writeFile: async (uri: FakeUri, bytes: Uint8Array) => {
      await fsp.writeFile(uri.fsPath, bytes);
    },
  },
  getConfiguration: (_section: string) => ({ get: (_key: string) => undefined }),
  textDocuments: [] as unknown[],
};

export const window = {
  showErrorMessage: async (message: string) => {
    fakeVscodeState.postedOpenErrors.push(message);
    return undefined;
  },
  showWarningMessage: async (_message: string) => undefined,
  setStatusBarMessage: (text: string, timeout?: number | boolean) => {
    fakeVscodeState.statusMessages.push({ text, timeout });
    return { dispose: () => {} };
  },
  createOutputChannel: (_name: string) => ({
    appendLine: (_line: string) => {},
    show: (_preserve?: boolean) => {},
    dispose: () => {},
  }),
  registerCustomEditorProvider: () => ({ dispose: () => {} }),
  showSaveDialog: async () => undefined,
  showOpenDialog: async () => undefined,
};

export const commands = {
  executeCommand: async (...args: unknown[]) => {
    fakeVscodeState.commands.push(args);
    return undefined;
  },
  registerCommand: () => ({ dispose: () => {} }),
};

export const env = {
  language: "en",
  openExternal: async (uri: FakeUri) => {
    fakeVscodeState.openedExternal.push(uri.toString());
    return true;
  },
};
