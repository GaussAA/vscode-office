/** Shared media metadata and formatting for parquet raw bytes and JSONL/JSON data URLs. */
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

export type RasterImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp";
export type RasterImageFormat = "png" | "jpeg" | "gif" | "webp" | "bmp";

export interface RasterImageType {
  mime: RasterImageMime;
  format: RasterImageFormat;
  extension: string;
}

/** The fixed raster set both media paths are allowed to decode. */
export const RASTER_IMAGE_TYPES: Record<string, RasterImageType> = {
  "image/png": { mime: "image/png", format: "png", extension: "png" },
  "image/jpeg": { mime: "image/jpeg", format: "jpeg", extension: "jpg" },
  "image/jpg": { mime: "image/jpeg", format: "jpeg", extension: "jpg" },
  "image/gif": { mime: "image/gif", format: "gif", extension: "gif" },
  "image/webp": { mime: "image/webp", format: "webp", extension: "webp" },
  "image/bmp": { mime: "image/bmp", format: "bmp", extension: "bmp" },
};

/**
 * Data-URL media types the JSONL/JSON value panel may preview. This mirrors the supported
 * containers parquet sniffs from raw bytes; MIME aliases map to the canonical type so save
 * filenames and labels agree across both sources.
 */
export const EMBEDDED_MEDIA_TYPES: Record<string, MediaTypeInfo> = {
  ...Object.fromEntries(
    Object.values(RASTER_IMAGE_TYPES).map((type): [string, MediaTypeInfo] => [
      type.mime,
      { kind: "image", mime: type.mime, extension: type.extension, supported: true },
    ]),
  ),
  "image/jpg": { kind: "image", mime: "image/jpeg", extension: "jpg", supported: true },
  "audio/wav": { kind: "audio", mime: "audio/wav", extension: "wav", supported: true },
  "audio/x-wav": { kind: "audio", mime: "audio/wav", extension: "wav", supported: true },
  "audio/mpeg": { kind: "audio", mime: "audio/mpeg", extension: "mp3", supported: true },
  "audio/mp3": { kind: "audio", mime: "audio/mpeg", extension: "mp3", supported: true },
  "audio/ogg": { kind: "audio", mime: "audio/ogg", extension: "ogg", supported: true },
  "audio/flac": { kind: "audio", mime: "audio/flac", extension: "flac", supported: true },
  "audio/mp4": { kind: "audio", mime: "audio/mp4", extension: "m4a", supported: true },
  "audio/x-m4a": { kind: "audio", mime: "audio/mp4", extension: "m4a", supported: true },
  "video/mp4": { kind: "video", mime: "video/mp4", extension: "mp4", supported: true },
  "video/webm": { kind: "video", mime: "video/webm", extension: "webm", supported: true },
  "video/quicktime": {
    kind: "video",
    mime: "video/quicktime",
    extension: "mov",
    supported: true,
  },
};

export function formatMediaSize(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function mediaPlaceholder(info: { mime: string }, bytes: number): string {
  return `[${info.mime} · ${formatMediaSize(bytes)}]`;
}
