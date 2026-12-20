/**
 * Media embedded in parquet values.
 *
 * A cell can carry raw video/audio/image bytes (for example `inputs.video.bytes` in the shots
 * export) or a base64 data URL nested in a JSON-like value. Raw bytes are sniffed by magic
 * bytes; strings use the shared data-URL MIME table. Detection never relies on field names or
 * extensions, and plain base64 text stays text.
 */

import { MAX_MEDIA_PREVIEW_BYTES } from "@/common/mediaSaveTypes";
import { embeddedMediaBytes, parseEmbeddedMedia } from "@/common/embeddedImage";
import {
  RASTER_IMAGE_TYPES,
  formatMediaSize,
  mediaPlaceholder,
  type MediaKind,
  type MediaTypeInfo,
} from "@/common/mediaValue";

export { formatMediaSize, mediaPlaceholder };
export type { MediaKind, MediaTypeInfo };

function raster(mime: keyof typeof RASTER_IMAGE_TYPES): MediaTypeInfo {
  const type = RASTER_IMAGE_TYPES[mime];
  return { kind: "image", mime: type.mime, extension: type.extension, supported: true };
}

export interface MediaCandidate extends MediaTypeInfo {
  /** Path from the file root, e.g. `inputs.video.bytes` or `images[0]`. */
  path: string;
  /** Raw bytes when the candidate came from a binary value. */
  bytes?: Uint8Array;
  /** Original data URL when the candidate came from a string; decoded only on activation. */
  dataUrl?: string;
  /** Decoded byte length (known for raw bytes, estimated from the data URL header). */
  byteLength: number;
}

/** Resolve a candidate's bytes only for an explicit preview or Save As. */
export function candidateBytes(candidate: MediaCandidate): Uint8Array | null {
  if (candidate.bytes) return candidate.bytes;
  if (candidate.dataUrl) return embeddedMediaBytes(candidate.dataUrl);
  return null;
}

export interface CollectedMedia {
  candidates: MediaCandidate[];
  /** There was at least one more media value (or the walk hit its node cap). */
  truncated: boolean;
}

export const MAX_MEDIA_CANDIDATES = 20;
const MAX_MEDIA_NODES = 50_000;
const MAX_MEDIA_DEPTH = 12;

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let index = 0; index < signature.length; index++) {
    if (bytes[offset + index] !== signature[index]) return false;
  }
  return true;
}

function ascii(bytes: Uint8Array, offset: number, text: string): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index++) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

/**
 * Identify the handful of raster/video/audio containers the viewer can render. SVG, HEIC and
 * AVIF are deliberately `supported: false`: they get an explicit unsupported card whose Save As
 * exports the original bytes, but are never handed to `<img>`. Unknown binary stays non-media.
 */
export function sniffMedia(bytes: Uint8Array): MediaTypeInfo | null {
  if (bytes.length < 4) return null;
  // Images: PNG, JPEG, GIF, WebP, BMP.
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return raster("image/png");
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return raster("image/jpeg");
  }
  if (ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a")) {
    return raster("image/gif");
  }
  if (startsWith(bytes, [0x42, 0x4d]) && bytes.length >= 14) {
    return raster("image/bmp");
  }
  if (bytes[0] === 0x3c) {
    // SVG is text/XML; it is recognised only so the user gets an explicit unsupported card with
    // Save As, never rendered into the panel.
    const prefix = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart();
    if (/^<svg[\s>]/i.test(prefix) || /^<\?xml[\s\S]{0,512}<svg[\s>]/i.test(prefix)) {
      return { kind: "image", mime: "image/svg+xml", extension: "svg", supported: false };
    }
  }
  if (ascii(bytes, 0, "RIFF") && bytes.length >= 12) {
    if (ascii(bytes, 8, "WEBP")) {
      return raster("image/webp");
    }
    if (ascii(bytes, 8, "WAVE")) {
      return { kind: "audio", mime: "audio/wav", extension: "wav", supported: true };
    }
  }
  // ISO BMFF: MP4/M4A/MOV, plus AVIF/HEIC which are recognised but intentionally not rendered.
  if (bytes.length >= 12 && ascii(bytes, 4, "ftyp")) {
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (brand === "avif" || brand === "avis") {
      return { kind: "image", mime: "image/avif", extension: "avif", supported: false };
    }
    if (["heic", "heix", "hevc", "hevx", "mif1", "msf1"].includes(brand)) {
      return { kind: "image", mime: "image/heic", extension: "heic", supported: false };
    }
    if (brand === "M4A ") {
      return { kind: "audio", mime: "audio/mp4", extension: "m4a", supported: true };
    }
    return { kind: "video", mime: "video/mp4", extension: "mp4", supported: true };
  }
  if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    return { kind: "video", mime: "video/webm", extension: "webm", supported: true };
  }
  if (ascii(bytes, 0, "OggS")) {
    return { kind: "audio", mime: "audio/ogg", extension: "ogg", supported: true };
  }
  if (ascii(bytes, 0, "fLaC")) {
    return { kind: "audio", mime: "audio/flac", extension: "flac", supported: true };
  }
  // MP3: ID3 tag, or an MPEG audio frame sync (layer bits must be non-zero).
  if (ascii(bytes, 0, "ID3")) {
    return { kind: "audio", mime: "audio/mpeg", extension: "mp3", supported: true };
  }
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && ((bytes[1] >> 1) & 0x03) !== 0) {
    return { kind: "audio", mime: "audio/mpeg", extension: "mp3", supported: true };
  }
  return null;
}

export function bytesOf(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return null;
}

export function mediaOfValue(value: unknown): { info: MediaTypeInfo; bytes: Uint8Array } | null {
  const bytes = bytesOf(value);
  if (!bytes) return null;
  const info = sniffMedia(bytes);
  return info ? { info, bytes } : null;
}

/** Whether a candidate may create a Blob and enter a media element in this webview. */
export function canPreviewMedia(byteLength: number): boolean {
  return byteLength <= MAX_MEDIA_PREVIEW_BYTES;
}

function appendPath(path: readonly string[], segment: string): string[] {
  return [...path, segment];
}

export function formatMediaPath(path: readonly string[]): string {
  let out = "";
  for (const segment of path) {
    if (!out) out = segment;
    else if (segment.startsWith("[")) out += segment;
    else out += `.${segment}`;
  }
  return out;
}

/**
 * Walk the selected value and list media leaves in document order. The selected value is
 * already in memory, so this is a wire-level scan; bytes themselves are only sniffed (a few
 * header bytes), never decoded here. It stops at 20 candidates / 50k nodes.
 */
export function collectMedia(
  value: unknown,
  rootPath: readonly string[],
  options: { maxCandidates?: number; maxNodes?: number; maxDepth?: number } = {},
): CollectedMedia {
  const maxCandidates = options.maxCandidates ?? MAX_MEDIA_CANDIDATES;
  const maxNodes = options.maxNodes ?? MAX_MEDIA_NODES;
  const maxDepth = options.maxDepth ?? MAX_MEDIA_DEPTH;
  const candidates: MediaCandidate[] = [];
  let nodes = 0;
  let truncated = false;
  const seen = new WeakSet<object>();

  const walk = (item: unknown, path: string[], depth: number): void => {
    if (truncated) return;
    nodes += 1;
    if (nodes > maxNodes) {
      truncated = true;
      return;
    }
    const bytes = bytesOf(item);
    if (bytes) {
      const info = sniffMedia(bytes);
      if (!info) return;
      if (candidates.length >= maxCandidates) {
        truncated = true;
        return;
      }
      candidates.push({
        ...info,
        path: formatMediaPath(path),
        bytes,
        byteLength: bytes.byteLength,
      });
      return;
    }
    if (typeof item === "string") {
      const embedded = parseEmbeddedMedia(item);
      if (!embedded) return;
      if (candidates.length >= maxCandidates) {
        truncated = true;
        return;
      }
      const { bytes: byteLength, ...info } = embedded;
      candidates.push({
        ...info,
        path: formatMediaPath(path),
        dataUrl: item,
        byteLength,
      });
      return;
    }
    if (depth >= maxDepth || typeof item !== "object" || item === null) return;
    if (item instanceof Date) return;
    if (seen.has(item)) return;
    seen.add(item);
    try {
      if (Array.isArray(item)) {
        for (let index = 0; index < item.length && !truncated; index++) {
          walk(item[index], appendPath(path, `[${index}]`), depth + 1);
        }
      } else {
        for (const [key, child] of Object.entries(item as Record<string, unknown>)) {
          if (truncated) break;
          walk(child, appendPath(path, key), depth + 1);
        }
      }
    } finally {
      seen.delete(item);
    }
  };

  walk(value, [...rootPath], 0);
  return { candidates, truncated };
}

/** A safe, descriptive filename for Save As: `<column>-row<N>-<relative media path>.<ext>`. */
export function suggestMediaFileName(
  candidate: MediaCandidate,
  column: string,
  rowIndex: number,
): string {
  let relative = candidate.path;
  if (relative === column) relative = "";
  else if (relative.startsWith(`${column}.`)) relative = relative.slice(column.length + 1);
  const segments = [
    column,
    `row${rowIndex + 1}`,
    ...relative
      .split(/[.[\]]+/)
      .map((part) => part.trim())
      .filter(Boolean)
      .filter((part, index, all) => !(index === all.length - 1 && part === "bytes")),
  ]
    .join("-")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${segments || "media"}.${candidate.extension}`;
}
