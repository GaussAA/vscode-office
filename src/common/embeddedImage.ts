import { decodeBase64 } from "./base64";
import {
  RASTER_IMAGE_TYPES,
  mediaPlaceholder,
  type RasterImageFormat,
  type RasterImageMime,
} from "./mediaValue";

/**
 * Inline raster images stored as base64 data URLs in JSON values (for example the
 * `messages[].content[].image_url.url` leaves of a JSONL record).
 *
 * Only the small, fixed raster set is recognized. SVG/AVIF/HEIC and remote http(s) URLs are
 * deliberately left as ordinary strings: the former has a larger safety surface, the latter
 * would require relaxing the webview image CSP and making network requests.
 */

export type EmbeddedImageMime = RasterImageMime;

export interface EmbeddedImageInfo {
  mime: EmbeddedImageMime;
  format: RasterImageFormat;
  /** Byte estimate from base64 length; the actual decoded image is loaded by the browser. */
  bytes: number;
}

/**
 * Parse the data URL header without copying or decoding its base64 payload.
 * Returns null for every non-matching string, including malformed/unsupported MIME types.
 */
export function parseEmbeddedImage(value: unknown): EmbeddedImageInfo | null {
  if (typeof value !== "string" || value.length < 20) return null;
  if (value.slice(0, 11).toLowerCase() !== "data:image/") return null;
  const comma = value.indexOf(",", 0);
  if (comma < 0 || comma > 160) return null;
  const header = value.slice(0, comma).toLowerCase();
  const semicolon = header.indexOf(";");
  if (semicolon < 0) return null;
  const mime = header.slice(5, semicolon);
  const matched = RASTER_IMAGE_TYPES[mime];
  if (!matched) return null;
  const params = header.slice(semicolon + 1).split(";");
  if (!params.includes("base64")) return null;
  const payloadLength = value.length - comma - 1;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const bytes = Math.max(0, Math.floor((payloadLength * 3) / 4) - padding);
  return { mime: matched.mime, format: matched.format, bytes };
}

/** Short summary used in tree rows and the collapsed value bar, e.g. `[image/jpeg · 213 KB]`. */
export function embeddedImageSummary(value: unknown): string | null {
  const info = parseEmbeddedImage(value);
  return info ? mediaPlaceholder(info, info.bytes) : null;
}

/** Decode the payload only for an explicit action such as Save As; never during selection. */
export function embeddedImageBytes(value: unknown): Uint8Array | null {
  if (!parseEmbeddedImage(value) || typeof value !== "string") return null;
  const comma = value.indexOf(",");
  if (comma < 0) return null;
  try {
    return decodeBase64(value.slice(comma + 1));
  } catch {
    return null;
  }
}
