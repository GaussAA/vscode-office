/**
 * The JSON Preview's source rule and message loop, without `vscode`.
 *
 * Same split as `jsonlHandlers` and `parquetHandlers`: the decisions that can be wrong (which
 * bytes the preview shows, whether a 500 MB file is read at all, which requests are malformed,
 * what a reload replaces) live here, and `jsonPreview.ts` keeps the panel and the wiring.
 */
import {
  JSON_MAX_ARRAY_BYTES,
  type JsonRecordRequest,
  type JsonRecordsRequest,
  type JsonSearchRequest,
} from "@/common/jsonPreviewTypes";
import { utf8ByteSize } from "@/service/entryClassifier";
import { JsonPreviewSession, type JsonRecordRange } from "@/service/jsonPreview";

export interface JsonSourceFingerprint {
  key: string;
  size: number;
  mtimeMs: number;
  ctimeMs?: number;
}

export interface JsonSource {
  text: string;
  byteSize: number;
  /** True only when the text is an unsaved editor buffer, i.e. it differs from the disk. */
  fromBuffer: boolean;
  /** A clean editor buffer has `fromBuffer: false` but is still buffer text, not disk bytes. */
  origin?: "disk" | "buffer";
  /** Cached top-level record ranges for this text, when the disk fingerprint matched. */
  records?: JsonRecordRange[] | null;
  fingerprint?: JsonSourceFingerprint;
}

/** The three ways the provider can reach a document; the provider backs them with `vscode`. */
export interface JsonSourceReader {
  /** Stable key for a disk fingerprint; without it the text is read but never cached. */
  key?: string;
  /** The editor that has this document open, if any. `isDirty` means it has unsaved edits. */
  openBuffer(): { text: string; isDirty: boolean } | undefined;
  stat(): PromiseLike<{ size: number; mtime?: number; ctime?: number }>;
  readFile(): PromiseLike<Uint8Array>;
}

/**
 * Read the open buffer when the file is open, otherwise the bytes on disk. The buffer wins
 * because the preview is explicitly opened from an editor and should show what that editor
 * shows; `fromBuffer` tells the UI only when those bytes are actually unsaved.
 */
export async function readJsonSource(reader: JsonSourceReader): Promise<JsonSource> {
  const open = reader.openBuffer();
  if (open) {
    return {
      text: open.text,
      byteSize: utf8ByteSize(open.text),
      fromBuffer: open.isDirty,
      origin: "buffer",
    };
  }

  const before = await reader.stat();
  // A file above this cap can only be too-large; do not read 500 MB to say so.
  if (before.size > JSON_MAX_ARRAY_BYTES) {
    return { text: "", byteSize: before.size, fromBuffer: false, origin: "disk" };
  }
  const bytes = await reader.readFile();
  let after: { size: number; mtime?: number; ctime?: number } | undefined;
  try {
    after = await reader.stat();
  } catch {
    // The bytes were readable but their disk snapshot can no longer be confirmed; use them
    // without a fingerprint instead of handing the cache a claim it cannot verify.
    after = undefined;
  }
  const fingerprint: JsonSourceFingerprint | undefined =
    reader.key &&
    after &&
    typeof before.mtime === "number" &&
    after.size === before.size &&
    after.mtime === before.mtime &&
    after.ctime === before.ctime &&
    bytes.byteLength === before.size
      ? {
          key: reader.key,
          size: before.size,
          mtimeMs: before.mtime,
          ...(typeof before.ctime === "number" ? { ctimeMs: before.ctime } : {}),
        }
      : undefined;
  return {
    text: new TextDecoder().decode(bytes),
    byteSize: bytes.byteLength,
    fromBuffer: false,
    origin: "disk",
    ...(fingerprint ? { fingerprint } : {}),
  };
}

/** The cache lookup is optional and must never make a readable document fail to open. */
export interface JsonRangeCacheReader {
  get(fingerprint: JsonSourceFingerprint): PromiseLike<JsonRecordRange[] | null>;
}

/**
 * Read the text and, only when it is a verified disk snapshot with a matching fingerprint,
 * attach the cached top-level ranges. The fingerprint is created by `readJsonSource` from
 * the same read, so old text can never be paired with a newer stat or a clean buffer with disk
 * bytes; without that fingerprint, neither lookup nor write should happen.
 */
export async function readJsonSourceWithCache(
  reader: JsonSourceReader,
  cache?: JsonRangeCacheReader | null,
): Promise<JsonSource> {
  const source = await readJsonSource(reader);
  if (!source.fingerprint || !cache) return source;
  try {
    const records = await cache.get(source.fingerprint);
    return { ...source, records };
  } catch {
    return source;
  }
}

export interface JsonPreviewHandlerContext {
  fileName: string;
  /** Stable across reloads: the webview keeps its query only when this stays the same. */
  cacheId: string;
  /** Read the document as it is now (`readJsonSource` over the provider's reader). */
  read: () => Promise<JsonSource>;
  emit: (type: string, payload: unknown) => void;
  /** A reload that could not read the document; the old session stays. */
  reportError: (message: string) => void;
  /** Store a freshly indexed range list for the next open/reload (ADR-0028). */
  storeRanges?: (fingerprint: JsonSourceFingerprint, ranges: JsonRecordRange[]) => void;
}

export function createJsonPreviewHandlers(context: JsonPreviewHandlerContext, initial: JsonSource) {
  const open = (source: JsonSource) => {
    const session = new JsonPreviewSession(
      source.text,
      source.byteSize,
      context.fileName,
      context.cacheId,
      source.fromBuffer,
      source.records,
    );
    if (source.fingerprint && !source.records) {
      const ranges = session.recordRanges;
      if (ranges) {
        try {
          context.storeRanges?.(source.fingerprint, ranges);
        } catch {
          // The cache is a convenience; the live session already has the ranges.
        }
      }
    }
    return session;
  };
  // The one owner of the session: a reload replaces it, so every handler reads it at call time.
  let session = open(initial);
  // A read may finish after a newer reload started (or after the panel closed). Only the newest
  // reload may install its session; older reads must not dispose it or emit stale information.
  let generation = 0;
  let disposed = false;

  const emitInfo = () => {
    context.emit("jsonInfo", session.info);
    const root = session.rootEntry;
    if (root) context.emit("jsonRoot", { entry: root });
  };

  return {
    /** Always the current session. */
    get session() {
      return session;
    },

    init: emitInfo,

    records(request?: Partial<JsonRecordsRequest>) {
      if (
        typeof request?.requestId !== "number" ||
        typeof request.start !== "number" ||
        typeof request.end !== "number"
      ) {
        return;
      }
      context.emit("jsonRecordsData", {
        requestId: request.requestId,
        records: session.recordsInWindow(request.start, request.end),
      });
    },

    record(request?: Partial<JsonRecordRequest>) {
      if (typeof request?.requestId !== "number" || typeof request.index !== "number") return;
      context.emit("jsonRecordData", {
        requestId: request.requestId,
        index: request.index,
        entry: session.record(request.index),
      });
    },

    search(request?: Partial<JsonSearchRequest>) {
      if (typeof request?.requestId !== "number" || typeof request.query !== "string") return;
      session.search(request.requestId, request.query, {
        onBatch: (batch) => context.emit("jsonSearchBatch", batch),
      });
    },

    cancelSearch() {
      session.cancelSearch();
    },

    /**
     * The file changed on disk, or the user asked for a reload. The new text is read first, so
     * a failed read leaves the old session (and whatever the webview shows) intact; only then is
     * the old session disposed, which also stops its running search.
     */
    async reload() {
      if (disposed) return;
      const requestGeneration = ++generation;
      try {
        const source = await context.read();
        if (disposed || requestGeneration !== generation) return;
        const next = open(source);
        const previous = session;
        session = next;
        previous.dispose();
        emitInfo();
      } catch (error) {
        if (disposed || requestGeneration !== generation) return;
        context.reportError(error instanceof Error ? error.message : String(error));
      }
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      generation++;
      session.dispose();
    },
  };
}
