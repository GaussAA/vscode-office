/**
 * Media embedded in parquet values.
 *
 * A cell can carry raw video/audio/image bytes (for example `inputs.video.bytes` in the shots
 * export). The viewer keeps those bytes as data: detection is by magic bytes, never by field
 * name or extension, and only `Uint8Array` / `ArrayBuffer` values are considered. Text that
 * merely looks like base64 or a data URL stays text.
 */

export type MediaKind = "video" | "audio" | "image";

export interface MediaTypeInfo {
  kind: MediaKind;
  mime: string;
  extension: string;
  /**
   * Recognised as a media container but deliberately not handed to the renderer (SVG, HEIC,
   * AVIF). Such candidates still get a card with the failure message and Save As.
   */
  supported: boolean;
}

export interface MediaCandidate extends MediaTypeInfo {
  /** Path from the file root, e.g. `inputs.video.bytes` or `images[0]`. */
  path: string;
  bytes: Uint8Array;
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
    return { kind: "image", mime: "image/png", extension: "png", supported: true };
  }
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { kind: "image", mime: "image/jpeg", extension: "jpg", supported: true };
  }
  if (ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a")) {
    return { kind: "image", mime: "image/gif", extension: "gif", supported: true };
  }
  if (startsWith(bytes, [0x42, 0x4d]) && bytes.length >= 14) {
    return { kind: "image", mime: "image/bmp", extension: "bmp", supported: true };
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
      return { kind: "image", mime: "image/webp", extension: "webp", supported: true };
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

export function formatMediaSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function mediaPlaceholder(info: MediaTypeInfo, bytes: number): string {
  return `[${info.mime} · ${formatMediaSize(bytes)}]`;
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
      candidates.push({ ...info, path: formatMediaPath(path), bytes });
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

/** Base64 without spreading a multi-megabyte array into `String.fromCharCode`. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunks: string[] = [];
  const block = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += block) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + block));
    chunks.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return btoa(chunks.join(""));
}
