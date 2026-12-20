/**
 * Wire format for saving one embedded media value through the VS Code save dialog.
 *
 * The webview already holds the bytes, so it sends them in bounded base64 chunks. A single
 * multi-megabyte message used to turn a 33 MB video into a ~44 MB string and made the save
 * path itself a memory spike; chunks keep every message and every decode bounded. The host
 * only validates the filename and writes the file chosen by the save dialog, never a path
 * supplied by the page.
 */
export const MEDIA_SAVE_CHUNK_BYTES = 1024 * 1024;
/** A single embedded media value above this cannot be saved through the webview bridge. */
export const MAX_MEDIA_SAVE_BYTES = 256 * 1024 * 1024;
/** A single candidate above this is not handed to a media element; it remains saveable. */
export const MAX_MEDIA_PREVIEW_BYTES = 128 * 1024 * 1024;

export interface MediaSaveRequest {
  requestId: number;
  /** Suggested basename (no directory); the save dialog lets the user change it. */
  fileName: string;
  totalBytes: number;
  chunkCount: number;
}

export interface MediaSaveChunk {
  requestId: number;
  /** Zero-based chunk index, sent in order. */
  index: number;
  base64: string;
}

export interface MediaSaveResult {
  requestId: number;
  saved: boolean;
  cancelled?: boolean;
  path?: string;
  error?: string;
}

export function mediaSaveChunkCount(totalBytes: number): number {
  return Math.max(1, Math.ceil(totalBytes / MEDIA_SAVE_CHUNK_BYTES));
}
