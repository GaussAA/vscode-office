import { decodeBase64 } from "./base64";
import {
  EMBEDDED_MEDIA_TYPES,
  RASTER_IMAGE_TYPES,
  mediaPlaceholder,
  type MediaTypeInfo,
  type RasterImageFormat,
  type RasterImageMime,
} from "./mediaValue";

/**
 * Inline media stored as base64 data URLs in JSON values (for example the
 * `messages[].content[].image_url.url` leaves of a JSONL record). Raster images keep the
 * legacy image helpers; audio/video are parsed by the broader media helper.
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

/** Parsed data-URL media header plus its estimated decoded byte count. */
export type EmbeddedMediaInfo = MediaTypeInfo & { bytes: number };

/**
 * Parse a base64 data URL header without copying or decoding its payload. Images use the
 * fixed raster set; audio/video use the same container types parquet sniffs from raw bytes.
 * Returns null for every non-matching string, including malformed/unsupported MIME types.
 */
export function parseEmbeddedMedia(value: unknown): EmbeddedMediaInfo | null {
  if (typeof value !== "string" || value.length < 20) return null;
  if (value.slice(0, 5).toLowerCase() !== "data:") return null;
  const comma = value.indexOf(",", 0);
  if (comma < 0 || comma > 160) return null;
  const header = value.slice(0, comma).toLowerCase();
  const semicolon = header.indexOf(";");
  if (semicolon < 0) return null;
  const mime = header.slice(5, semicolon);
  const matched = EMBEDDED_MEDIA_TYPES[mime];
  if (!matched) return null;
  const params = header.slice(semicolon + 1).split(";");
  if (!params.includes("base64")) return null;
  const payloadLength = value.length - comma - 1;
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  const bytes = Math.max(0, Math.floor((payloadLength * 3) / 4) - padding);
  return { ...matched, bytes };
}

/** Raster image only; audio/video and unsupported containers stay outside this legacy helper. */
export function parseEmbeddedImage(value: unknown): EmbeddedImageInfo | null {
  const media = parseEmbeddedMedia(value);
  if (!media || media.kind !== "image" || !media.supported) return null;
  const matched = RASTER_IMAGE_TYPES[media.mime];
  if (!matched) return null;
  return { mime: matched.mime, format: matched.format, bytes: media.bytes };
}

/** Short summary used in tree rows and the collapsed value bar, e.g. `[image/jpeg · 213 KB]`. */
export function embeddedImageSummary(value: unknown): string | null {
  const info = parseEmbeddedImage(value);
  return info ? mediaPlaceholder(info, info.bytes) : null;
}

/** Summary for every supported embedded data-URL media kind. */
export function embeddedMediaSummary(value: unknown): string | null {
  const info = parseEmbeddedMedia(value);
  return info ? mediaPlaceholder(info, info.bytes) : null;
}

/** Decode the payload only for an explicit action such as Save As; never during selection. */
export function embeddedMediaBytes(value: unknown): Uint8Array | null {
  if (!parseEmbeddedMedia(value) || typeof value !== "string") return null;
  const comma = value.indexOf(",");
  if (comma < 0) return null;
  try {
    return decodeBase64(value.slice(comma + 1));
  } catch {
    return null;
  }
}

export function embeddedImageBytes(value: unknown): Uint8Array | null {
  if (!parseEmbeddedImage(value)) return null;
  return embeddedMediaBytes(value);
}
