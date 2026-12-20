import { encodeBase64 } from "@/common/base64";
import {
  MAX_MEDIA_SAVE_BYTES,
  MEDIA_SAVE_CHUNK_BYTES,
  mediaSaveChunkCount,
} from "@/common/mediaSaveTypes";

export interface MediaSaveEmitter {
  emit(event: string, data?: unknown): void;
}

let nextRequestId = 0;

/**
 * Shared webview sender for the chunked Save As protocol. Parquet raw media and JSONL/JSON
 * inline images both call this, so request ids, chunk boundaries, and the size limit cannot
 * drift between the two value panels.
 */
export async function sendMediaSave(
  emitter: MediaSaveEmitter,
  bytes: Uint8Array,
  fileName: string,
): Promise<"sent" | "too-large"> {
  const totalBytes = bytes.byteLength;
  if (totalBytes <= 0) throw new Error("Media value is empty");
  if (totalBytes > MAX_MEDIA_SAVE_BYTES) return "too-large";

  const requestId = ++nextRequestId;
  const chunkCount = mediaSaveChunkCount(totalBytes);
  emitter.emit("mediaSave", { requestId, fileName, totalBytes, chunkCount });
  for (let index = 0; index < chunkCount; index++) {
    const start = index * MEDIA_SAVE_CHUNK_BYTES;
    const end = Math.min(totalBytes, start + MEDIA_SAVE_CHUNK_BYTES);
    emitter.emit("mediaSaveChunk", {
      requestId,
      index,
      base64: encodeBase64(bytes.subarray(start, end)),
    });
    // Let the webview breathe between chunks; a 33 MB video is 33 messages, not one
    // 44 MB string followed by a frozen event loop.
    if (index + 1 < chunkCount) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return "sent";
}
