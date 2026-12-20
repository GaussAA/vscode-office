import { Buffer } from "node:buffer";
import {
  MAX_MEDIA_SAVE_BYTES,
  MEDIA_SAVE_CHUNK_BYTES,
  mediaSaveChunkCount,
  type MediaSaveChunk,
  type MediaSaveRequest,
} from "@/common/mediaSaveTypes";

const MAX_PENDING_SAVES = 4;
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

export interface CompletedMediaSave {
  requestId: number;
  fileName: string;
  bytes: Buffer;
}

export type MediaSaveChunkResult =
  | { done: false }
  | { done: true; save: CompletedMediaSave }
  | { error: string };

interface PendingSave {
  requestId: number;
  fileName: string;
  totalBytes: number;
  chunkCount: number;
  nextIndex: number;
  receivedBytes: number;
  chunks: Buffer[];
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** Keep a suggested basename from a webview safe for the save dialog's default URI. */
export function sanitizeMediaFileName(fileName: string): string {
  const sanitized = Array.from(fileName)
    .map((character) =>
      character.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(character) ? "-" : character,
    )
    .join("");
  return sanitized.replace(/^\.+/, "").trim().slice(0, 120) || "media.bin";
}

/**
 * Reassemble chunked media bytes from the webview. The class is pure and synchronous, so the
 * protocol's ordering, size, and duplicate-request rules are unit-testable without VS Code.
 */
export class MediaSaveAssembler {
  private readonly pending = new Map<number, PendingSave>();

  begin(request: Partial<MediaSaveRequest> | undefined): { ok: true } | { error: string } {
    if (
      !request ||
      !isNonNegativeInteger(request.requestId) ||
      typeof request.fileName !== "string" ||
      !isNonNegativeInteger(request.totalBytes) ||
      !isNonNegativeInteger(request.chunkCount)
    ) {
      return { error: "Invalid media save request" };
    }
    if (request.totalBytes <= 0 || request.totalBytes > MAX_MEDIA_SAVE_BYTES) {
      return {
        error: `Media is larger than the ${MAX_MEDIA_SAVE_BYTES / 1024 / 1024} MB save limit`,
      };
    }
    if (request.chunkCount !== mediaSaveChunkCount(request.totalBytes)) {
      return { error: "Media save chunk count does not match its byte length" };
    }
    if (this.pending.has(request.requestId)) {
      return { error: "Duplicate media save request" };
    }
    if (this.pending.size >= MAX_PENDING_SAVES) {
      return { error: "Too many media saves are in progress" };
    }
    this.pending.set(request.requestId, {
      requestId: request.requestId,
      fileName: request.fileName,
      totalBytes: request.totalBytes,
      chunkCount: request.chunkCount,
      nextIndex: 0,
      receivedBytes: 0,
      chunks: [],
    });
    return { ok: true };
  }

  chunk(chunk: Partial<MediaSaveChunk> | undefined): MediaSaveChunkResult {
    if (
      !chunk ||
      !isNonNegativeInteger(chunk.requestId) ||
      !isNonNegativeInteger(chunk.index) ||
      typeof chunk.base64 !== "string"
    ) {
      return { error: "Invalid media save chunk" };
    }
    const pending = this.pending.get(chunk.requestId);
    if (!pending) return { error: "Unknown media save request" };
    if (chunk.index !== pending.nextIndex) {
      this.pending.delete(pending.requestId);
      return { error: "Media save chunks arrived out of order" };
    }
    const expectedBytes =
      chunk.index === pending.chunkCount - 1
        ? pending.totalBytes - chunk.index * MEDIA_SAVE_CHUNK_BYTES
        : MEDIA_SAVE_CHUNK_BYTES;
    if (
      chunk.base64.length === 0 ||
      chunk.base64.length % 4 !== 0 ||
      !BASE64_PATTERN.test(chunk.base64)
    ) {
      this.pending.delete(pending.requestId);
      return { error: "Media save chunk is not valid base64" };
    }
    const bytes = Buffer.from(chunk.base64, "base64");
    if (bytes.byteLength !== expectedBytes) {
      this.pending.delete(pending.requestId);
      return { error: "Media save chunk has the wrong byte length" };
    }
    pending.chunks.push(bytes);
    pending.nextIndex += 1;
    pending.receivedBytes += bytes.byteLength;
    if (pending.nextIndex < pending.chunkCount) return { done: false };

    this.pending.delete(pending.requestId);
    if (pending.receivedBytes !== pending.totalBytes) {
      return { error: "Media save ended before all bytes arrived" };
    }
    return {
      done: true,
      save: {
        requestId: pending.requestId,
        fileName: pending.fileName,
        bytes: Buffer.concat(pending.chunks, pending.totalBytes),
      },
    };
  }

  clear(): void {
    this.pending.clear();
  }
}
