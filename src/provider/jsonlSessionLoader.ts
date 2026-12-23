/**
 * Owner of JSONL indexing attempts and their relation to the disk index cache.
 *
 * Opening a document is asynchronous: the fingerprint, source handle, cache lookup, index build
 * and cache write can each yield. A Clear cache or a newer reload can happen during any of
 * those yields. Each attempt therefore belongs to a cache epoch, carries its own cancellation
 * token, and is checked after every await: stale work may not install a session or write an
 * index back into the cache. Only the newest non-reload open joins an existing attempt.
 */
import type { ByteSource } from "@/common/byteSource";
import type { FileFingerprint } from "@/common/fileFingerprint";
import type { JsonlIndex } from "@/service/jsonlDocument";
import { JsonlFile } from "@/service/jsonlFile";
import { JsonlIndexCancelled } from "@/service/jsonlIndexCancelled";
import { JsonlSession } from "@/service/jsonlSession";

export interface JsonlSessionCache {
  get(fingerprint: FileFingerprint): Promise<JsonlIndex | null>;
  set(fingerprint: FileFingerprint, index: JsonlIndex): Promise<boolean>;
  clear(): Promise<void>;
}

export interface JsonlOpenOptions {
  /** A reload must supersede an older attempt instead of joining it. */
  replace?: boolean;
  /** Cancellation owned by the document; true once the document is closed. */
  cancel?: { readonly cancelled: boolean };
  onProgress?: (loaded: number, total: number) => void;
}

export interface JsonlSessionLoaderOptions<D extends object> {
  cache: JsonlSessionCache;
  fingerprint(document: D): Promise<FileFingerprint | null>;
  openSource(document: D): Promise<ByteSource>;
}

interface Attempt<D extends object> {
  document: D;
  progressCallbacks: Array<(loaded: number, total: number) => void>;
  cancelled: boolean;
  epoch: number;
  cacheWrite: Promise<void> | null;
}

interface Inflight<D extends object> {
  attempt: Attempt<D>;
  promise: Promise<JsonlSession>;
}

export class JsonlSessionLoader<D extends object> {
  private readonly inflight = new Map<D, Inflight<D>>();
  private readonly attempts = new Set<Attempt<D>>();
  private cacheEpoch = 0;
  /** The currently running cache clear; new opens wait on it before touching the cache. */
  private clearGate: Promise<void> | null = null;

  constructor(private readonly options: JsonlSessionLoaderOptions<D>) {}

  async open(document: D, openOptions: JsonlOpenOptions = {}): Promise<JsonlSession> {
    if (openOptions.cancel?.cancelled) throw new JsonlIndexCancelled();
    const existing = this.inflight.get(document);
    if (existing && !openOptions.replace && this.isActive(existing.attempt, openOptions.cancel)) {
      if (openOptions.onProgress) existing.attempt.progressCallbacks.push(openOptions.onProgress);
      return await existing.promise;
    }
    if (existing) this.invalidate(existing.attempt);

    const attempt: Attempt<D> = {
      document,
      progressCallbacks: openOptions.onProgress ? [openOptions.onProgress] : [],
      cancelled: false,
      epoch: this.cacheEpoch,
      cacheWrite: null,
    };
    const promise = this.runAttempt(document, attempt, openOptions);
    const entry: Inflight<D> = { attempt, promise };
    this.inflight.set(document, entry);
    this.attempts.add(attempt);
    try {
      return await promise;
    } finally {
      this.attempts.delete(attempt);
      if (this.inflight.get(document) === entry) this.inflight.delete(document);
    }
  }

  /**
   * Make every current attempt stale, wait for any cache write already started by one of them,
   * then clear the disk cache. Opens made during the clear wait for this gate before reading
   * or writing the cache, so they cannot observe an entry that is about to be deleted.
   */
  async clearCaches(): Promise<void> {
    this.cacheEpoch++;
    const pendingWrites: Promise<void>[] = [];
    for (const attempt of this.attempts) {
      this.invalidate(attempt);
      if (attempt.cacheWrite) pendingWrites.push(attempt.cacheWrite);
    }
    const previousGate = this.clearGate;
    const operation = (async () => {
      if (previousGate) await previousGate;
      if (pendingWrites.length > 0) {
        await Promise.allSettled(pendingWrites);
      }
      await this.options.cache.clear();
    })();
    const gate = operation.then(
      () => undefined,
      () => undefined,
    );
    this.clearGate = gate;
    try {
      await operation;
    } finally {
      if (this.clearGate === gate) this.clearGate = null;
    }
  }

  private invalidate(attempt: Attempt<D>): void {
    attempt.cancelled = true;
    if (this.inflight.get(attempt.document)?.attempt === attempt) {
      this.inflight.delete(attempt.document);
    }
  }

  private isActive(attempt: Attempt<D>, cancel?: { readonly cancelled: boolean }): boolean {
    return !attempt.cancelled && attempt.epoch === this.cacheEpoch && cancel?.cancelled !== true;
  }

  private ensureActive(attempt: Attempt<D>, cancel?: { readonly cancelled: boolean }): void {
    if (!this.isActive(attempt, cancel)) throw new JsonlIndexCancelled();
  }

  private async waitForCacheClear(
    attempt: Attempt<D>,
    cancel?: { readonly cancelled: boolean },
  ): Promise<void> {
    while (this.clearGate) {
      const gate = this.clearGate;
      await gate;
      this.ensureActive(attempt, cancel);
      if (this.clearGate === gate) return;
    }
    this.ensureActive(attempt, cancel);
  }

  private async runAttempt(
    document: D,
    attempt: Attempt<D>,
    openOptions: JsonlOpenOptions,
  ): Promise<JsonlSession> {
    let source: ByteSource | null = null;
    let file: JsonlFile | null = null;
    try {
      const fingerprint = await this.options.fingerprint(document);
      this.ensureActive(attempt, openOptions.cancel);
      await this.waitForCacheClear(attempt, openOptions.cancel);

      source = await this.options.openSource(document);
      this.ensureActive(attempt, openOptions.cancel);

      let cachedIndex: JsonlIndex | null = null;
      if (fingerprint) {
        try {
          cachedIndex = await this.options.cache.get(fingerprint);
        } catch {
          cachedIndex = null;
        }
        this.ensureActive(attempt, openOptions.cancel);
      }

      if (cachedIndex) {
        file = await JsonlFile.open(source, cachedIndex);
        source = null;
        this.ensureActive(attempt, openOptions.cancel);
        const session = new JsonlSession(file);
        file = null;
        return session;
      }

      file = await JsonlFile.open(source, undefined, {
        onProgress: (loaded, total) => {
          if (!this.isActive(attempt, openOptions.cancel)) return;
          for (const callback of attempt.progressCallbacks) {
            try {
              callback(loaded, total);
            } catch {
              // A progress listener must not break indexing.
            }
          }
        },
        cancel: {
          get cancelled() {
            return attempt.cancelled || openOptions.cancel?.cancelled === true;
          },
        },
      });
      source = null;
      this.ensureActive(attempt, openOptions.cancel);

      if (fingerprint) {
        let pending: Promise<unknown>;
        try {
          pending = Promise.resolve(this.options.cache.set(fingerprint, file.index));
        } catch {
          pending = Promise.resolve(false);
        }
        const write = pending.then(
          () => undefined,
          () => undefined,
        );
        attempt.cacheWrite = write;
        try {
          await write;
        } finally {
          if (attempt.cacheWrite === write) attempt.cacheWrite = null;
        }
        this.ensureActive(attempt, openOptions.cancel);
      }

      const session = new JsonlSession(file);
      file = null;
      return session;
    } catch (error) {
      file?.close();
      if (source) void source.close?.();
      if (!this.isActive(attempt, openOptions.cancel)) throw new JsonlIndexCancelled();
      throw error;
    }
  }
}
