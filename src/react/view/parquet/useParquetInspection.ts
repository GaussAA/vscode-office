import { useCallback, useEffect, useMemo, useState } from "react";
import { $t } from "../../i18n/i18nConfig.ts";
import { formatCellValue } from "@/common/parquetCellFormat";
import type { ParquetColumnInfo } from "@/common/parquetReader";
import { ANNOUNCE_DELAY_MS } from "./parquetLayout";
import { jsonPrettyText, jsonPreviewText, tokenizeJson, type JsonToken } from "./parquetPreview";
import { collectMedia, mediaOfValue, mediaPlaceholder, type MediaCandidate } from "./parquetMedia";
import { looksLikeMarkdown } from "./parquetMarkdownDetect.ts";

/**
 * How much of a value the expanded panel renders. A LIST column can hold thousands of elements;
 * the panel is a reader, not a dump, and copy still receives the untruncated value.
 */
export const INSPECT_PREVIEW_LIMIT = 20_000;

export interface ParquetSelection {
  row: number;
  column: string;
  value: unknown;
}

export interface ParquetInspection {
  type: string | undefined;
  full: string;
  text: string;
  body: string;
  key: string;
  size: { chars: number; bytes: number; shown: string; truncated: boolean };
  /** Colourisable syntax tokens for the expanded body; null when it is not JSON. */
  tokens: JsonToken[] | null;
  /** The selected string reads as Markdown; Formatted renders it, Raw shows the source. */
  markdown: boolean;
  /** Media leaves inside the selected value, in document order (at most 20). */
  media: MediaCandidate[];
  mediaTruncated: boolean;
  expanded: boolean;
  raw: boolean;
  announcement: string;
  toggleRaw: () => void;
  toggleExpanded: () => void;
  collapse: () => void;
}

/**
 * Everything derived from the selected cell: the compact and expanded renderings, the copy text,
 * the expansion identity and the delayed screen-reader announcement. The viewer keeps only the
 * selection itself; the panel and the grid share this one model.
 */
export function useParquetInspection(
  inspected: ParquetSelection | null,
  columns: ParquetColumnInfo[],
): ParquetInspection {
  // `open` is the panel state independent of which row/column is selected: once open, moving
  // to another ordinary value updates the content but keeps reading. Media selection opens it
  // automatically when the selection changes; the user can still close any selection.
  const [open, setOpen] = useState(false);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const [lastKey, setLastKey] = useState("");
  const [raw, setRaw] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const type = inspected
    ? columns.find((column) => column.name === inspected.column)?.type
    : undefined;
  const collected = useMemo(
    () =>
      inspected
        ? collectMedia(inspected.value, [inspected.column])
        : { candidates: [], truncated: false },
    [inspected],
  );
  const media = collected.candidates;
  const topMedia = inspected ? mediaOfValue(inspected.value) : null;
  const full = inspected
    ? inspected.value === null || inspected.value === undefined
      ? $t("parquet.nullLabel")
      : topMedia
        ? mediaPlaceholder(topMedia.info, topMedia.bytes.byteLength)
        : media.length > 0
          ? (jsonPreviewText(inspected.value, Infinity) ?? formatCellValue(inspected.value, type))
          : formatCellValue(inspected.value, type)
    : "";
  // The grid already treats a JSON *string* as a container; the bar and panel must agree.
  // Bound both serializations before they exist: a struct can hold a multi-megabyte video
  // blob, and the panel only ever shows INSPECT_PREVIEW_LIMIT characters.
  const jsonCompact = inspected
    ? jsonPreviewText(inspected.value, INSPECT_PREVIEW_LIMIT + 1)
    : null;
  const jsonPretty = inspected ? jsonPrettyText(inspected.value, INSPECT_PREVIEW_LIMIT + 1) : null;
  const markdown =
    !!inspected &&
    typeof inspected.value === "string" &&
    jsonPretty === null &&
    looksLikeMarkdown(inspected.value);
  const selectionText = inspected ? (jsonCompact ?? full) : "";
  // The bar is a one-line summary. A README can be hundreds of kilobytes; the panel, Raw and
  // Copy are the full-value channels, so do not put the whole string into a button.
  const text = selectionText.length > 320 ? `${selectionText.slice(0, 320)}…` : selectionText;

  const body = useMemo(() => {
    if (!inspected) return "";
    if (jsonPretty !== null) {
      // A JSON string's raw form is the file's string (quoted and escaped), not the pretty
      // object; a real container's raw form is compact JSON.
      if (typeof inspected.value === "string") {
        return raw ? JSON.stringify(inspected.value) : jsonPretty;
      }
      return raw ? (jsonCompact ?? full) : jsonPretty;
    }
    if (typeof inspected.value === "string") {
      // Markdown's Raw form is its source, not a JSON-quoted string: the user is comparing the
      // rendered document with its Markdown, and the source is what they can copy/edit.
      if (markdown) return inspected.value;
      return raw ? JSON.stringify(inspected.value) : inspected.value;
    }
    if (inspected.value === null || inspected.value === undefined) return full;
    return full;
  }, [full, inspected, jsonCompact, jsonPretty, markdown, raw]);

  const size = useMemo(() => {
    const capped = body.slice(0, INSPECT_PREVIEW_LIMIT);
    return {
      chars: full.length,
      // Encoding a multi-hundred-megabyte cell just to render its meta line blocks the panel;
      // for giant values report the character count as a bounded approximation instead.
      bytes: full.length > 1_000_000 ? full.length : new TextEncoder().encode(full).length,
      shown: capped,
      truncated: body.length > capped.length,
    };
  }, [body, full]);

  const tokens = useMemo(() => {
    if (jsonPretty === null) return null;
    // No grid caps here: `shown` is already bounded by INSPECT_PREVIEW_LIMIT, and the body must
    // keep its newlines/indentation for the expanded reader.
    return tokenizeJson(size.shown, {
      preserveWhitespace: true,
      maxTokens: Number.POSITIVE_INFINITY,
      maxChars: Number.POSITIVE_INFINITY,
    });
  }, [jsonPretty, size.shown]);

  const key = inspected ? `${inspected.row}:${inspected.column}` : "";
  // React's documented "adjust state when an input changes" pattern: a new selection is
  // classified before paint, so a media value opens immediately and a following ordinary
  // selection still sees `open === true`.
  if (key !== lastKey) {
    setLastKey(key);
    if (key === "") {
      setOpen(false);
      setDismissedKey(null);
    } else if (media.length > 0) {
      setOpen(true);
      setDismissedKey(null);
    }
  }
  const expanded = key !== "" && (open || (media.length > 0 && dismissedKey !== key));

  useEffect(() => {
    if (!inspected) return;
    const timer = window.setTimeout(() => {
      setAnnouncement(`${inspected.column} · row ${inspected.row + 1} · ${text}`);
    }, ANNOUNCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [inspected, text]);

  const toggleRaw = useCallback(() => setRaw((current) => !current), []);
  const toggleExpanded = useCallback(() => {
    if (expanded) {
      setOpen(false);
      setDismissedKey(key);
    } else {
      setOpen(true);
      setDismissedKey(null);
    }
  }, [expanded, key]);
  const collapse = useCallback(() => {
    setOpen(false);
    setDismissedKey(key);
  }, [key]);

  return {
    type,
    full,
    text,
    body,
    key,
    size,
    tokens,
    markdown,
    media,
    mediaTruncated: collected.truncated,
    expanded,
    raw,
    announcement,
    toggleRaw,
    toggleExpanded,
    collapse,
  };
}
