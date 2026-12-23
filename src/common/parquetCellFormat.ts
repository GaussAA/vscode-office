/**
 * Parquet cell value formatting for display.
 *
 * Converts Parquet column values (bytes, dates, nested structures, etc.) into
 * human-readable strings for table cells. Used by both the webview table and
 * the inspector panel.
 *
 * @module parquetCellFormat
 */

import { toDisplayText } from "@/common/displayText";
import { isLargeText } from "@/common/largeText";
import { isRawJsonNumber, rawJsonNumberText } from "@/common/losslessJson";

/** A binary cell is bytes; a JSON object of control characters is not a value. */
const BINARY_PREVIEW_BYTES = 24;

function formatBinary(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "0 B";
  const preview = Array.from(bytes.subarray(0, BINARY_PREVIEW_BYTES), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join(" ");
  return `0x${preview}${bytes.byteLength > BINARY_PREVIEW_BYTES ? ` … (${bytes.byteLength} B)` : ""}`;
}

export function isBinaryType(type: string): boolean {
  const upper = type.toUpperCase();
  return (
    upper === "BYTE_ARRAY" ||
    upper === "FIXED_LEN_BYTE_ARRAY" ||
    upper.includes("BSON") ||
    upper.includes("GEOMETRY") ||
    upper.includes("GEOGRAPHY")
  );
}

function isTextType(type: string): boolean {
  const upper = type.toUpperCase();
  return (
    upper.includes("STRING") ||
    upper.includes("UTF8") ||
    upper.includes("CHAR") ||
    upper.includes("JSON") ||
    upper.includes("UUID") ||
    upper.includes("ENUM")
  );
}

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();

/** Decode only when the bytes are valid UTF-8; otherwise keep the hex representation. */
function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return utf8Decoder.decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Inside a container the table's container renderer writes bytes as one contiguous hex string.
 * There is no declared-format escape hatch here: raw mode keeps annotated strings as strings,
 * so every remaining byte array is binary data and must not be guessed back into text.
 */
function formatNestedBytes(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `0x${hex}`;
}

function formatUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return hex.length === 32
    ? `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
    : formatBinary(bytes);
}

function stringifyNested(value: unknown): string {
  const seen = new WeakSet<object>();
  const write = (item: unknown): string => {
    if (item === null || item === undefined) return "null";
    if (isRawJsonNumber(item)) return rawJsonNumberText(item);
    if (typeof item === "string") return JSON.stringify(item);
    if (typeof item === "bigint") return JSON.stringify(item.toString());
    if (typeof item === "number") {
      if (Object.is(item, -0)) return "-0";
      return Number.isFinite(item) ? JSON.stringify(item) : String(item);
    }
    if (typeof item === "boolean") return item ? "true" : "false";
    if (item instanceof Uint8Array) return JSON.stringify(formatNestedBytes(item));
    if (item instanceof ArrayBuffer) {
      return JSON.stringify(formatNestedBytes(new Uint8Array(item)));
    }
    if (item instanceof Date) {
      return Number.isNaN(item.getTime()) ? "null" : JSON.stringify(item.toISOString());
    }
    if (typeof item === "symbol" || typeof item === "function") return "null";
    if (Array.isArray(item)) {
      if (seen.has(item)) throw new TypeError("Converting circular structure to JSON");
      seen.add(item);
      const text = `[${item.map((entry) => write(entry)).join(",")}]`;
      seen.delete(item);
      return text;
    }
    if (typeof item === "object") {
      if (seen.has(item)) throw new TypeError("Converting circular structure to JSON");
      seen.add(item);
      const record = item as Record<string, unknown>;
      const parts: string[] = [];
      for (const key of Object.keys(record)) {
        const child = record[key];
        if (child === undefined || typeof child === "function" || typeof child === "symbol") {
          continue;
        }
        parts.push(`${JSON.stringify(key)}:${write(child)}`);
      }
      seen.delete(item);
      return `{${parts.join(",")}}`;
    }
    return "null";
  };
  return write(value);
}

export function formatCellValue(value: unknown, declaredType?: string): string {
  if (isLargeText(value)) return value.preview;
  if (isRawJsonNumber(value)) return rawJsonNumberText(value);
  if (value instanceof Uint8Array) {
    if (declaredType?.toUpperCase() === "UUID") return formatUuid(value);
    if (declaredType && isTextType(declaredType)) {
      return decodeUtf8(value) ?? formatBinary(value);
    }
    return formatBinary(value);
  }
  if (value instanceof ArrayBuffer) {
    return formatCellValue(new Uint8Array(value), declaredType);
  }
  // hyparquet decodes a plain BYTE_ARRAY as UTF-8 by default. That is convenient for
  // text but turns arbitrary bytes into control characters; only the declared physical
  // type can tell us whether those bytes were meant to be text.
  if (typeof value === "string" && declaredType && isBinaryType(declaredType)) {
    return formatBinary(utf8Encoder.encode(value));
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return "Invalid Date";
    const iso = value.toISOString();
    return declaredType?.toUpperCase() === "DATE" ? iso.slice(0, 10) : iso;
  }
  if (typeof value === "number") {
    // String(-0) loses the sign; everything else (including NaN and ±Infinity) is already
    // the same literal the generic display helper shows.
    return Object.is(value, -0) ? "-0" : toDisplayText(value);
  }
  // Nested values need a JSON-syntax writer that keeps the information native JSON.stringify
  // drops: NaN / ±Infinity and -0 stay recognisable literals, exact raw numbers stay verbatim,
  // bigint and bytes keep their existing JSON-string projection. This matches the table's
  // container renderer and the top-level display text.
  if (Array.isArray(value) || (typeof value === "object" && value !== null)) {
    try {
      return stringifyNested(value);
    } catch {
      // fall through to the generic display helper for cyclic structures
    }
  }
  return toDisplayText(value);
}
