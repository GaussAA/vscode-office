import { useCallback, useEffect, useMemo, useState } from "react";
import { $t } from "../../i18n/i18nConfig.ts";
import type { ParquetColumnInfo } from "@/common/parquetReader";
import { ANNOUNCE_DELAY_MS } from "./parquetLayout";
import { jsonPrettyText, jsonPreviewText } from "./parquetPreview";
import { tokenizeJson, type JsonToken } from "../../util/jsonTokens.ts";
import { collectMedia, mediaOfValue, type MediaCandidate } from "./parquetMedia";
import { looksLikeMarkdown } from "@/common/markdownDetect";
import { isLargeText, largeTextToString } from "@/common/largeText";
import {
  INSPECT_PREVIEW_LIMIT,
  parquetFullText,
  parquetScalarText,
  parquetSizeInfo,
} from "./parquetInspection";

export { INSPECT_PREVIEW_LIMIT } from "./parquetInspection";

export interface ParquetSelection {
  row: number;
  column: string;
  value: unknown;
}

export interface ParquetInspection {
  type: string | undefined;
  /** Full text for Copy; generated only when the user asks for it. */
  fullText: () => string;
  text: string;
  body: string;
  key: string;
  size: {
    chars: number;
    bytes: number;
    charsEstimated: boolean;
    bytesEstimated: boolean;
    shown: string;
    truncated: boolean;
  };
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
 * Everything derived from the selected cell: the compact and expanded renderings, the copy
 * thunk, the expansion identity and the delayed screen-reader announcement. The viewer keeps
 * only the selection itself; the panel and the grid share this one model.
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
  const largeText = inspected && isLargeText(inspected.value) ? inspected.value : null;
  const collected = useMemo(
    () =>
      inspected && !largeText
        ? collectMedia(inspected.value, [inspected.column])
        : { candidates: [], truncated: false },
    [inspected, largeText],
  );
  const media = collected.candidates;
  const topMedia = useMemo(
    () => (inspected && !largeText ? mediaOfValue(inspected.value) : null),
    [inspected, largeText],
  );
  // Both compact and pretty previews are bounded before they exist: a struct can hold a
  // multi-megabyte video blob, and the panel only ever shows INSPECT_PREVIEW_LIMIT characters.
  const jsonCompact =
    inspected && !largeText ? jsonPreviewText(inspected.value, INSPECT_PREVIEW_LIMIT + 1) : null;
  const jsonPretty =
    inspected && !largeText ? jsonPrettyText(inspected.value, INSPECT_PREVIEW_LIMIT + 1) : null;
  const markdown =
    !!inspected &&
    !largeText &&
    typeof inspected.value === "string" &&
    jsonPretty === null &&
    looksLikeMarkdown(inspected.value);
  const nullLabel = $t("parquet.nullLabel");
  const scalarText = largeText
    ? largeText.preview
    : inspected && jsonCompact === null
      ? parquetScalarText(inspected.value, type, topMedia, nullLabel)
      : "";
  const selectionText = inspected ? (jsonCompact ?? scalarText) : "";
  // The bar is a one-line summary. A README can be hundreds of kilobytes; the panel, Raw and
  // Copy are the full-value channels, so do not put the whole string into a button.
  const text = selectionText.length > 320 ? `${selectionText.slice(0, 320)}…` : selectionText;
  const fullText = useCallback(() => {
    if (!inspected) return "";
    if (largeText) return largeTextToString(largeText);
    return parquetFullText(inspected.value, type, media.length > 0, topMedia, nullLabel);
  }, [inspected, type, media.length, topMedia, nullLabel, largeText]);

  const body = useMemo(() => {
    if (!inspected) return "";
    if (largeText) return largeText.preview;
    if (jsonPretty !== null) {
      // A JSON string's raw form is the file's string (quoted and escaped), not the pretty
      // object; a real container's raw form is compact JSON.
      if (typeof inspected.value === "string") {
        return raw ? JSON.stringify(inspected.value) : jsonPretty;
      }
      return raw ? (jsonCompact ?? scalarText) : jsonPretty;
    }
    if (typeof inspected.value === "string") {
      // Markdown's Raw form is its source, not a JSON-quoted string: the user is comparing the
      // rendered document with its Markdown, and the source is what they can copy/edit.
      if (markdown) return inspected.value;
      return raw ? JSON.stringify(inspected.value) : inspected.value;
    }
    return scalarText;
  }, [inspected, jsonPretty, jsonCompact, raw, markdown, scalarText, largeText]);

  const size = useMemo(() => {
    if (largeText) {
      return {
        chars: largeText.length,
        bytes: largeText.length,
        charsEstimated: false,
        bytesEstimated: true,
        shown: largeText.preview,
        truncated: largeText.length > largeText.preview.length,
      };
    }
    // A JSON *string* is parsed for the Formatted view, but Copy still returns the original
    // string. Measure that same text rather than the canonical compact JSON.
    const stringValue = inspected && typeof inspected.value === "string" ? inspected.value : null;
    return parquetSizeInfo(
      body,
      stringValue === null ? jsonCompact : null,
      stringValue ?? scalarText,
    );
  }, [body, jsonCompact, scalarText, inspected, largeText]);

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
    fullText,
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
