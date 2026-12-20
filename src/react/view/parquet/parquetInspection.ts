import { formatCellValue } from "@/common/parquetCellFormat";
import { mediaPlaceholder, type MediaTypeInfo } from "./parquetMedia";
import { jsonPreviewText } from "./parquetPreview";

/**
 * How much of a value the expanded panel renders. A LIST column can hold thousands of
 * elements; the panel is a reader, not a dump, and Copy still receives the untruncated value.
 */
export const INSPECT_PREVIEW_LIMIT = 20_000;

/** Values above this length report a lower-bound byte count instead of scanning the whole text. */
const SCALAR_BYTE_ESTIMATE_FROM = 1_000_000;

export interface ParquetTopMedia {
  info: MediaTypeInfo;
  bytes: Uint8Array;
}

export interface ParquetInspectionSize {
  chars: number;
  bytes: number;
  charsEstimated: boolean;
  bytesEstimated: boolean;
  shown: string;
  truncated: boolean;
}

/** Text for a scalar or a top-level media value; never called for a container. */
export function parquetScalarText(
  value: unknown,
  type: string | undefined,
  topMedia: ParquetTopMedia | null,
  nullLabel: string,
): string {
  if (value === null || value === undefined) return nullLabel;
  if (topMedia) return mediaPlaceholder(topMedia.info, topMedia.bytes.byteLength);
  return formatCellValue(value, type);
}

/**
 * Build Copy's text on demand. Containers used to be serialized in full for every selection,
 * including media-bearing structs whose other fields can contain hundreds of megabytes of
 * text. Keeping this behind a thunk moves that cost to the user's explicit Copy action.
 */
export function parquetFullText(
  value: unknown,
  type: string | undefined,
  hasMedia: boolean,
  topMedia: ParquetTopMedia | null,
  nullLabel: string,
): string {
  if (value === null || value === undefined) return nullLabel;
  if (topMedia) return mediaPlaceholder(topMedia.info, topMedia.bytes.byteLength);
  if (hasMedia) return jsonPreviewText(value, Infinity) ?? formatCellValue(value, type);
  return formatCellValue(value, type);
}

/**
 * Size metadata without forcing the full Copy string into memory. For a container the compact
 * preview is bounded at `limit + 1`; once it is cut we only know a lower bound, and the UI
 * renders that number with "≥". A huge scalar still has an exact character count, while its
 * UTF-8 byte count is a lower bound because scanning hundreds of millions of characters just
 * to print the header would itself block the panel.
 */
export function parquetSizeInfo(
  body: string,
  jsonCompact: string | null,
  scalarText: string,
  limit = INSPECT_PREVIEW_LIMIT,
): ParquetInspectionSize {
  const shown = body.slice(0, limit);
  const truncated = body.length > shown.length;
  let chars: number;
  let bytes: number;
  let charsEstimated = false;
  let bytesEstimated = false;
  if (jsonCompact !== null) {
    chars = jsonCompact.length;
    charsEstimated = chars > limit;
    if (charsEstimated) {
      bytes = chars;
      bytesEstimated = true;
    } else {
      bytes = new TextEncoder().encode(jsonCompact).length;
    }
  } else {
    chars = scalarText.length;
    if (chars > SCALAR_BYTE_ESTIMATE_FROM) {
      bytes = chars;
      bytesEstimated = true;
    } else {
      bytes = new TextEncoder().encode(scalarText).length;
    }
  }
  return { chars, bytes, charsEstimated, bytesEstimated, shown, truncated };
}
