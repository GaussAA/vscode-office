/**
 * Display helpers for one parquet cell.
 *
 * Polars/Hugging Face files often encode a list as a JSON *string* (`'["a","b"]'`) rather
 * than a parquet LIST, while other files use a real LIST. Both should read like data, not
 * like one green string. These helpers are pure so the cell and its unit tests agree on
 * what counts as a JSON container and how much of a long one is rendered.
 */

import { mediaPlaceholder, sniffMedia } from "./parquetMedia.ts";

export type JsonTokenType =
  | "key"
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "punct"
  | "ellipsis"
  /** Whitespace between tokens; only emitted when `preserveWhitespace` is on (the inspector). */
  | "space";

export interface JsonToken {
  type: JsonTokenType;
  text: string;
}

export interface JsonTokenizeOptions {
  /**
   * Emit the text between tokens as `space` tokens. The grid's one-line preview does not need
   * it; the expanded inspector renders indented JSON and must preserve newlines/indentation.
   */
  preserveWhitespace?: boolean;
  maxTokens?: number;
  maxChars?: number;
}

/** Enough tokens to explain a nested row at a glance; the title still has the full value. */
const MAX_PREVIEW_TOKENS = 80;
const MAX_PREVIEW_CHARS = 320;
/** The grid never needs more than this many characters of a serialized container. */
export const PARQUET_CELL_JSON_CHARS = 2048;
/** A defensive cap for callers that still hand the tokenizer an unbounded string. */
const MAX_TOKENIZE_SCAN = 1_000_000;

/** Parsing a JSON container larger than this would freeze the grid on huge text cells. */
export const JSON_CONTAINER_PARSE_MAX_CHARS = 2_000_000;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  return (
    !(value instanceof Date) && !(value instanceof Uint8Array) && !(value instanceof ArrayBuffer)
  );
}

/**
 * JSON.stringify with the same container semantics as before, but it can stop at `maxChars`.
 *
 * A structured parquet cell can contain a multi-megabyte string (shots datasets embed the
 * whole video as `inputs.video.bytes`). Calling JSON.stringify on it builds a second huge
 * string for every visible row, and the old regex tokenizer then overflowed V8's stack on the
 * escaped bytes before it could apply its 320-character cap. This writer appends only the
 * requested prefix, so the grid stays bounded by the preview budget rather than by the data.
 */
function stringifyJsonContainer(
  value: unknown,
  space: number,
  maxChars = Number.POSITIVE_INFINITY,
): string | null {
  const parts: string[] = [];
  const limit = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : Infinity;
  let used = 0;
  let truncated = false;
  const append = (text: string): boolean => {
    if (truncated) return false;
    if (text.length === 0) return true;
    if (used + text.length > limit) {
      const room = Math.max(0, limit - used);
      if (room > 0) parts.push(text.slice(0, room));
      used += room;
      truncated = true;
      return false;
    }
    parts.push(text);
    used += text.length;
    return true;
  };
  let trapped = false;
  const markTruncated = () => {
    if (trapped) return;
    trapped = true;
    parts.push("…");
    used += 1;
  };
  const pretty = space > 0;
  const indent = (depth: number) => (pretty ? `\n${" ".repeat(Math.max(0, depth) * space)}` : "");
  const colon = pretty ? ": " : ":";
  const hex = "0123456789abcdef";
  const seen = new WeakSet<object>();

  const writeString = (text: string) => {
    if (!append('"')) return;
    for (let index = 0; index < text.length; index++) {
      if (truncated) break;
      const code = text.charCodeAt(index);
      let piece: string;
      if (code === 0x22) piece = '\\"';
      else if (code === 0x5c) piece = "\\\\";
      else if (code === 0x08) piece = "\\b";
      else if (code === 0x0c) piece = "\\f";
      else if (code === 0x0a) piece = "\\n";
      else if (code === 0x0d) piece = "\\r";
      else if (code === 0x09) piece = "\\t";
      else if (code < 0x20) piece = `\\u${code.toString(16).padStart(4, "0")}`;
      else if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(index + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          piece = text.slice(index, index + 2);
          index += 1;
        } else {
          piece = `\\u${code.toString(16).padStart(4, "0")}`;
        }
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        piece = `\\u${code.toString(16).padStart(4, "0")}`;
      } else piece = text[index];
      if (!append(piece)) break;
    }
    if (truncated) {
      markTruncated();
      parts.push('"');
      used += 1;
      return;
    }
    // Keep the token closed even when its body was cut: the tokenizer can then show it as a
    // string token with an ellipsis instead of misreading the rest as punctuation.
    if (!append('"')) {
      markTruncated();
      parts.push('"');
      used += 1;
    }
  };
  const writeHex = (bytes: Uint8Array) => {
    if (!append('"0x')) return;
    for (let index = 0; index < bytes.length && !truncated; index++) {
      const byte = bytes[index];
      append(hex[byte >> 4]);
      append(hex[byte & 15]);
    }
    if (truncated) {
      markTruncated();
      parts.push('"');
      used += 1;
      return;
    }
    if (!append('"')) {
      markTruncated();
      parts.push('"');
      used += 1;
    }
  };
  const writeValue = (item: unknown, depth: number): void => {
    if (truncated) return;
    if (item === null || item === undefined) {
      append("null");
      return;
    }
    if (typeof item === "string") {
      writeString(item);
      return;
    }
    if (typeof item === "bigint") {
      writeString(item.toString());
      return;
    }
    if (typeof item === "number") {
      append(Number.isFinite(item) ? (Object.is(item, -0) ? "0" : JSON.stringify(item)) : "null");
      return;
    }
    if (typeof item === "boolean") {
      append(item ? "true" : "false");
      return;
    }
    if (item instanceof Uint8Array) {
      const media = sniffMedia(item);
      if (media) writeString(mediaPlaceholder(media, item.byteLength));
      else writeHex(item);
      return;
    }
    if (item instanceof ArrayBuffer) {
      const bytes = new Uint8Array(item);
      const media = sniffMedia(bytes);
      if (media) writeString(mediaPlaceholder(media, item.byteLength));
      else writeHex(bytes);
      return;
    }
    if (item instanceof Date) {
      append(Number.isNaN(item.getTime()) ? "null" : JSON.stringify(item.toISOString()));
      return;
    }
    if (Array.isArray(item)) {
      if (seen.has(item)) throw new TypeError("Converting circular structure to JSON");
      seen.add(item);
      append("[");
      for (let index = 0; index < item.length && !truncated; index++) {
        if (index > 0) append(",");
        if (pretty) append(indent(depth + 1));
        writeValue(item[index], depth + 1);
      }
      if (!truncated && pretty && item.length > 0) append(indent(depth));
      if (!truncated) append("]");
      seen.delete(item);
      return;
    }
    if (typeof item === "object") {
      if (seen.has(item)) throw new TypeError("Converting circular structure to JSON");
      seen.add(item);
      const record = item as Record<string, unknown>;
      const keys = Object.keys(record).filter((key) => {
        const child = record[key];
        return child !== undefined && typeof child !== "function" && typeof child !== "symbol";
      });
      append("{");
      let wrote = false;
      for (const key of keys) {
        if (truncated) break;
        if (wrote) append(",");
        if (pretty) append(indent(depth + 1));
        writeString(key);
        if (truncated) break;
        append(colon);
        writeValue(record[key], depth + 1);
        wrote = true;
      }
      if (!truncated && pretty && wrote) append(indent(depth));
      if (!truncated) append("}");
      seen.delete(item);
      return;
    }
    append("null");
  };

  try {
    writeValue(value, 0);
    if (truncated) markTruncated();
    return parts.join("");
  } catch {
    return null;
  }
}

/** The parsed container behind a cell, or null when the cell is a scalar/plain string. */
function parseJsonContainer(value: unknown): unknown {
  let parsed: unknown = value;
  if (typeof value === "string") {
    // A single rows JSON string can be hundreds of megabytes. JSON.parse on it would block
    // the grid for seconds or run out of memory; show its bounded plain-text prefix instead.
    if (value.length > JSON_CONTAINER_PARSE_MAX_CHARS) return null;
    const text = value.trim();
    if (!text.startsWith("[") && !text.startsWith("{")) return null;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch {
      return null;
    }
  }
  if (!Array.isArray(parsed) && !isPlainRecord(parsed)) return null;
  return parsed;
}

/**
 * Canonical one-line JSON text for a container, or null when the cell is a scalar.
 *
 * A string is only parsed when its first non-space character is `[` or `{`: a description
 * that merely contains a bracketed phrase must stay plain text.
 */
export function jsonPreviewText(value: unknown, maxChars = Infinity): string | null {
  const parsed = parseJsonContainer(value);
  return parsed === null ? null : stringifyJsonContainer(parsed, 0, maxChars);
}

/**
 * Indented JSON for the expanded inspector. A STRING containing a JSON object is parsed too:
 * Hugging Face/Polars files often store a whole object as a string, and "Formatted" must not
 * leave it as one escaped line (the grid already treats it as a container).
 */
export function jsonPrettyText(value: unknown, maxChars = Infinity): string | null {
  const parsed = parseJsonContainer(value);
  return parsed === null ? null : stringifyJsonContainer(parsed, 2, maxChars);
}

/**
 * Split canonical JSON into colourisable tokens. The caller decides the class names; this
 * only labels syntax. Keys are strings followed by `:`, which is the one piece of context a
 * flat token list needs to distinguish `"name"` from `"alpha"`.
 */
export function tokenizeJson(text: string, options: JsonTokenizeOptions = {}): JsonToken[] {
  const tokenPattern =
    /("(?:\\.|[^"\\])*")|([{}[\],:])|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)/g;
  const tokens: JsonToken[] = [];
  let usedChars = 0;
  let lastEnd = 0;
  let match: RegExpExecArray | null;
  const maxTokens = options.maxTokens ?? MAX_PREVIEW_TOKENS;
  const maxChars = options.maxChars ?? MAX_PREVIEW_CHARS;
  // The regex must never walk a whole multi-megabyte string token: V8's backtracking stack
  // overflows on a giant escaped JSON string before the token/char budget can apply.
  const scanLimit = Number.isFinite(maxChars)
    ? Math.min(text.length, MAX_TOKENIZE_SCAN, Math.max(maxChars + 2048, 4096))
    : Math.min(text.length, MAX_TOKENIZE_SCAN);
  const scanText = text.slice(0, scanLimit);

  const appendEllipsis = () => {
    if (tokens.at(-1)?.type === "ellipsis") return;
    tokens.push({ type: "ellipsis", text: "…" });
  };
  /** Preserve the gap before the next token when the caller renders indented JSON. */
  const pushGap = (end: number) => {
    if (!options.preserveWhitespace || end <= lastEnd) return;
    tokens.push({ type: "space", text: scanText.slice(lastEnd, end) });
    lastEnd = end;
  };

  while ((match = tokenPattern.exec(scanText))) {
    pushGap(match.index);
    const raw = match[0];
    const end = match.index + raw.length;
    lastEnd = end;
    if (tokens.length >= maxTokens) {
      appendEllipsis();
      return tokens;
    }

    let type: JsonTokenType = "punct";
    if (match[1]) {
      const after = scanText.slice(end);
      type = /^\s*:/.test(after) ? "key" : "string";
    } else if (match[3]) {
      type = "number";
    } else if (match[4]) {
      type = match[4] === "null" ? "null" : "boolean";
    }

    const remaining = maxChars - usedChars;
    if (raw.length > remaining) {
      tokens.push({ type, text: `${raw.slice(0, Math.max(1, remaining - 1))}…` });
      return tokens;
    }
    tokens.push({ type, text: raw });
    usedChars += raw.length;
  }

  pushGap(scanText.length);
  if (scanLimit < text.length || (text.endsWith("…") && tokens.at(-1)?.type !== "ellipsis")) {
    appendEllipsis();
  }
  return tokens;
}
