import type { AsyncBuffer, FileMetaData } from "hyparquet";
import { readParquetRows, type ParquetFileInfo } from "@/common/parquetReader";
import { isLargeText, type LargeText } from "@/common/largeText";
import type { ParquetWorkerRequest, ParquetWorkerResponse } from "./parquetWorkerProtocol";

export interface ParquetWorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
}

export interface ParquetWorkerOptions {
  utf8?: boolean;
  /** Test seam; production uses the bundled module worker. */
  createWorker?: () => ParquetWorkerLike;
}

export interface ParquetRowsReader {
  readonly mode: "worker" | "main";
  readRows(start: number, end: number): Promise<Record<string, unknown>[]>;
  dispose(): void;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function browserWorker(): ParquetWorkerLike {
  return new Worker(new URL("./parquetWorker.ts", import.meta.url), {
    type: "module",
  }) as unknown as ParquetWorkerLike;
}

function collectLargeTexts(
  value: unknown,
  out: Map<number, LargeText>,
  seen = new WeakSet<object>(),
): void {
  if (!value || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  if (isLargeText(value)) {
    out.set(value.id, value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectLargeTexts(item, out, seen);
    return;
  }
  if (value instanceof Uint8Array || value instanceof ArrayBuffer || value instanceof Date) return;
  for (const item of Object.values(value as Record<string, unknown>)) {
    collectLargeTexts(item, out, seen);
  }
}

interface PendingRead {
  resolve: (rows: Record<string, unknown>[]) => void;
  reject: (error: Error) => void;
  rows?: Record<string, unknown>[];
  placeholders?: Map<number, LargeText>;
  remainingChunks?: number;
}

interface PendingSlice {
  resolve: (buffer: ArrayBuffer) => void;
  reject: (error: Error) => void;
}

/**
 * Main-thread proxy for a parquet decode worker. The main thread keeps the range-cached
 * AsyncBuffer (and therefore the byte accounting); the worker only asks for ranges and does
 * the CPU-heavy hyparquet decode off the UI thread.
 */
export class ParquetWorkerClient {
  private readonly worker: ParquetWorkerLike;
  private readonly pendingReads = new Map<number, PendingRead>();
  private readonly pendingSlices = new Map<number, PendingSlice>();
  private nextRead = 0;
  private nextSlice = 0;
  private disposed = false;
  private failed = false;

  constructor(
    private readonly file: AsyncBuffer,
    metadata: FileMetaData,
    options: ParquetWorkerOptions = {},
  ) {
    this.worker = (options.createWorker ?? browserWorker)();
    this.worker.onmessage = (event) => this.onMessage(event.data as ParquetWorkerResponse);
    this.worker.onerror = (event) => {
      this.failAll(new Error(event.message || "Parquet decode worker failed"));
    };
    this.worker.onmessageerror = () => {
      this.failAll(new Error("Parquet decode worker sent an unreadable message"));
    };
    this.worker.postMessage({
      type: "init",
      metadata,
      byteLength: file.byteLength,
      utf8: options.utf8 ?? false,
    } satisfies ParquetWorkerRequest);
  }

  readRows(start: number, end: number): Promise<Record<string, unknown>[]> {
    if (this.disposed || this.failed) {
      return Promise.reject(new Error("Parquet decode worker is not available"));
    }
    const id = ++this.nextRead;
    return new Promise((resolve, reject) => {
      this.pendingReads.set(id, { resolve, reject });
      this.worker.postMessage({ type: "read", id, start, end } satisfies ParquetWorkerRequest);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.worker.terminate();
    this.rejectAll(new Error("Parquet decode worker disposed"));
  }

  private onMessage(message: ParquetWorkerResponse): void {
    if (message.type === "sliceRequest") {
      const id = ++this.nextSlice;
      this.pendingSlices.set(id, {
        resolve: (buffer) => {
          // The main-thread range cache may hand back its stored ArrayBuffer. Transferring it
          // would detach the cache; copy first, then transfer the copy to the worker.
          const copy = buffer.slice(0);
          this.worker.postMessage(
            { type: "sliceResult", id: message.id, buffer: copy } satisfies ParquetWorkerRequest,
            [copy],
          );
        },
        reject: (error) => {
          this.worker.postMessage({
            type: "sliceError",
            id: message.id,
            message: errorMessage(error),
          } satisfies ParquetWorkerRequest);
        },
      });
      void Promise.resolve(this.file.slice(message.start, message.end)).then(
        (buffer: ArrayBuffer) => {
          const pending = this.pendingSlices.get(id);
          if (!pending) return;
          this.pendingSlices.delete(id);
          pending.resolve(buffer);
        },
        (error: unknown) => {
          const pending = this.pendingSlices.get(id);
          if (!pending) return;
          this.pendingSlices.delete(id);
          pending.reject(error instanceof Error ? error : new Error(errorMessage(error)));
        },
      );
      return;
    }
    if (message.type === "rows") {
      const pending = this.pendingReads.get(message.id);
      if (!pending) return;
      if (message.largeTexts && message.largeTexts.length > 0) {
        const placeholders = new Map<number, LargeText>();
        collectLargeTexts(message.rows, placeholders);
        pending.rows = message.rows;
        pending.placeholders = placeholders;
        pending.remainingChunks = message.largeTexts.reduce(
          (total, entry) => total + entry.chunkCount,
          0,
        );
        if (pending.remainingChunks === 0) {
          this.pendingReads.delete(message.id);
          pending.resolve(message.rows);
        }
        return;
      }
      this.pendingReads.delete(message.id);
      pending.resolve(message.rows);
      return;
    }
    if (message.type === "textChunk") {
      const pending = this.pendingReads.get(message.readId);
      if (!pending || !pending.placeholders) return;
      const placeholder = pending.placeholders.get(message.textId);
      if (!placeholder) return;
      if (message.index >= 0 && message.index < placeholder.chunkCount) {
        placeholder.chunks[message.index] = message.chunk;
      }
      pending.remainingChunks = Math.max(0, (pending.remainingChunks ?? 0) - 1);
      if (pending.remainingChunks === 0 && pending.rows) {
        this.pendingReads.delete(message.readId);
        pending.resolve(pending.rows);
      }
      return;
    }
    if (message.type === "error") {
      if (message.id === undefined) {
        this.failAll(new Error(message.message));
        return;
      }
      const pending = this.pendingReads.get(message.id);
      if (!pending) return;
      this.pendingReads.delete(message.id);
      pending.reject(new Error(message.message));
    }
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pendingReads.values()) pending.reject(error);
    for (const pending of this.pendingSlices.values()) pending.reject(error);
    this.pendingReads.clear();
    this.pendingSlices.clear();
  }

  private failAll(error: Error): void {
    if (this.failed) return;
    this.failed = true;
    this.rejectAll(error);
  }
}

/**
 * Build a row reader that uses a worker when available and falls back to the main-thread
 * decoder on any worker failure. The fallback keeps correctness (and CSP-restricted hosts)
 * working even if the worker path cannot start.
 */
export function createParquetRowsReader(
  info: ParquetFileInfo,
  options: ParquetWorkerOptions = {},
): ParquetRowsReader {
  let client: ParquetWorkerClient | null = null;
  let mode: "worker" | "main" = "main";
  let disposed = false;
  if (options.createWorker || typeof Worker !== "undefined") {
    try {
      client = new ParquetWorkerClient(info.file, info.metadata, options);
      mode = "worker";
    } catch {
      client = null;
    }
  }

  return {
    get mode() {
      return mode;
    },
    async readRows(start, end) {
      const active = client;
      if (active) {
        try {
          return await active.readRows(start, end);
        } catch (error) {
          if (disposed) throw error;
          active.dispose();
          if (client === active) {
            client = null;
            mode = "main";
          }
          console.warn("[parquet] rows: worker failed, falling back to main thread", error);
        }
      }
      return readParquetRows(info.file, info.metadata, start, end, {
        utf8: options.utf8 ?? false,
      });
    },
    dispose() {
      disposed = true;
      client?.dispose();
      client = null;
    },
  };
}
