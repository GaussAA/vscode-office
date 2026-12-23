/**
 * Parquet file reading and schema analysis.
 *
 * Core parser for Apache Parquet files using the hyparquet library.
 * Handles metadata extraction, schema parsing, and row reading with
 * support for various compression codecs (ZSTD, GZIP, BROTLI, LZ4, SNAPPY).
 *
 * This module is shared between the webview and the host: the webview uses it for
 * table paging, and the host uses it for column profiling. Both can import from
 * `@/common` without circular dependencies.
 *
 * @module parquetReader
 */

import {
  parquetMetadataAsync,
  parquetReadObjects,
  parquetSchema,
  type AsyncBuffer,
  type FileMetaData,
  type ParquetParsers,
} from "hyparquet";
// Fork addition: decode ZSTD/GZIP/BROTLI/LZ4 columns (upstream shipped SNAPPY only).
import { compressors } from "hyparquet-compressors";
import { jsonFromParquetBytes } from "@/common/losslessJson";
import { asyncBufferFrom, describeColumn, type ColumnDescription } from "@/common/parquetSchema";

/** JSON-annotated columns are decoded losslessly for every data-reading path. */
export const parquetReadJsonParsers: Pick<ParquetParsers, "jsonFromBytes"> = {
  jsonFromBytes: jsonFromParquetBytes,
};

const PROTO_KEY = "__proto__";

/**
 * hyparquet's MAP assembly copies entries into `{}` with `obj[key] = value`. A key named
 * `__proto__` therefore hits the inherited setter and disappears. The parser has no schema
 * context (key or value), so the exact string is wrapped during assembly; as a map key its
 * @@toPrimitive returns a private Symbol, and after assembly the symbol property is restored
 * to an own data property `__proto__`. Marker values are unwrapped recursively, so ordinary
 * strings — including a literal `__proto__` value — are returned as primitive strings.
 */
class ProtectedProtoString {
  constructor(private readonly key: symbol) {}

  [Symbol.toPrimitive](): symbol {
    return this.key;
  }
}

export interface ParquetDataReadSupport {
  parsers: Partial<Pick<ParquetParsers, "jsonFromBytes" | "stringFromBytes">>;
  /** Undo the MAP key protection on assembled rows. No-op when the file has no MAP column. */
  repairRows(rows: Record<string, unknown>[]): void;
}

function schemaContainsMap(metadata: FileMetaData): boolean {
  return (metadata.schema ?? []).some(
    (element) =>
      element.converted_type === "MAP" ||
      element.converted_type === "MAP_KEY_VALUE" ||
      element.logical_type?.type === "MAP",
  );
}

/**
 * Parsers and post-assembly repair for `parquetReadObjects` / `readParquetRows`.
 *
 * Object reads assemble nested columns, including MAPs, so they need both the lossless JSON
 * parser and the `__proto__` map-key protection. Flat page scans only need `jsonFromBytes`
 * and can pass `parquetReadJsonParsers` directly.
 */
export function createParquetDataReadSupport(metadata: FileMetaData): ParquetDataReadSupport {
  if (!schemaContainsMap(metadata)) {
    return { parsers: parquetReadJsonParsers, repairRows: () => {} };
  }
  const keySymbol = Symbol("parquet map key __proto__");
  const marker = new ProtectedProtoString(keySymbol);
  const decoder = new TextDecoder();
  const parsers: ParquetDataReadSupport["parsers"] = {
    ...parquetReadJsonParsers,
    stringFromBytes(bytes: Uint8Array) {
      if (!bytes) return undefined;
      const text = decoder.decode(bytes);
      return text === PROTO_KEY ? marker : text;
    },
  };
  const seen = new WeakSet<object>();
  const repair = (value: unknown): unknown => {
    if (value === marker) return PROTO_KEY;
    if (value === null || typeof value !== "object") return value;
    if (
      value instanceof Date ||
      value instanceof ArrayBuffer ||
      ArrayBuffer.isView(value) ||
      seen.has(value)
    ) {
      return value;
    }
    seen.add(value);
    if (Array.isArray(value)) {
      for (let index = 0; index < value.length; index++) {
        value[index] = repair(value[index]);
      }
      return value;
    }
    const record = value as Record<PropertyKey, unknown>;
    const hasProtectedKey = Object.prototype.hasOwnProperty.call(record, keySymbol);
    const protectedValue = hasProtectedKey ? record[keySymbol] : undefined;
    if (hasProtectedKey) delete record[keySymbol];
    for (const key of Object.keys(record)) {
      const child = record[key];
      const repaired = repair(child);
      if (repaired !== child) record[key] = repaired;
    }
    if (hasProtectedKey) {
      Object.defineProperty(record, PROTO_KEY, {
        value: repair(protectedValue),
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }
    return value;
  };
  return {
    parsers,
    repairRows(rows) {
      for (let index = 0; index < rows.length; index++) {
        rows[index] = repair(rows[index]) as Record<string, unknown>;
      }
    },
  };
}

export interface ParquetColumnInfo extends ColumnDescription {
  // All fields inherited from ColumnDescription
}

export interface ParquetFileInfo {
  file: AsyncBuffer;
  metadata: FileMetaData;
  columns: ParquetColumnInfo[];
  rowCount: number;
  createdBy?: string;
}

/**
 * Rows read per source call.
 *
 * A parquet data page costs the same to decode whether one row or twenty thousand are asked for
 * — measured on a 202 MB / 1.1 M row / 49 column file: 50 rows and 20,000 rows both read 22.6 MB
 * and took ~1.4 s. Page-sized reads therefore paid the full price on every turn; a chunk pays it
 * once per hundred pages.
 */
export const PARQUET_CHUNK_SIZE = 5_000;

function isAsyncBuffer(source: ArrayBuffer | AsyncBuffer): source is AsyncBuffer {
  const candidate = source as AsyncBuffer;
  return typeof candidate?.slice === "function" && typeof candidate?.byteLength === "number";
}

export async function openParquetFile(
  source: ArrayBuffer | AsyncBuffer,
  options: {
    /**
     * Bytes hyparquet may pull from the tail before it knows how big the footer is.
     *
     * The default (512 KB) is a latency trade: one request, slightly too many bytes. The
     * profile gate is a byte-count invariant, so it asks for the 8-byte footer magic instead
     * and lets the second, exact-sized read fetch the metadata.
     */
    initialFetchSize?: number;
  } = {},
): Promise<ParquetFileInfo> {
  const file = isAsyncBuffer(source) ? source : asyncBufferFrom(source);
  const metadata = await parquetMetadataAsync(file, {
    initialFetchSize: options.initialFetchSize,
  });
  const schemaTree = parquetSchema(metadata);
  // Top-level columns only. `getPhysicalColumns` returns leaf paths, so a LIST column
  // named `tags` came out as three "columns" (`tags.list.element`…), while the row
  // objects are keyed by the top-level name — the lookup missed and rendered NULL.
  const columns: ParquetColumnInfo[] = schemaTree.children.map((child) =>
    describeColumn(child.element, child.children.length > 0),
  );
  return {
    file,
    metadata,
    columns,
    rowCount: Number(metadata.num_rows),
    createdBy: metadata.created_by,
  };
}

/** Read a row range only — the table pages through big files with this. */
export async function readParquetRows(
  file: AsyncBuffer,
  metadata: FileMetaData,
  start: number,
  end: number,
  options: { utf8?: boolean } = {},
): Promise<Record<string, unknown>[]> {
  const rowCount = Number(metadata.num_rows);
  const from = Math.max(0, Math.min(start, rowCount));
  const to = Math.max(from, Math.min(end, rowCount));
  if (to <= from) {
    return [];
  }
  const support = createParquetDataReadSupport(metadata);
  const rows = await parquetReadObjects({
    file,
    metadata,
    rowStart: from,
    rowEnd: to,
    rowFormat: "object",
    // Raw bytes are the default: only annotated UTF8/STRING columns become text. This is the
    // same reading the host scans use, so a plain BYTE_ARRAY cannot render differently per surface.
    utf8: options.utf8 ?? false,
    parsers: support.parsers,
    compressors,
  });
  support.repairRows(rows);
  return rows;
}
