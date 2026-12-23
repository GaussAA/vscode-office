/**
 * The column profile, answered from row-group metadata only.
 *
 * Why this lives in `src/service`: the parquet read path (byte source, paging, search) is still
 * in the webview, and ADR-0020 raises it to the host one capability at a time. The profile is
 * the first capability, and it is the one that must never decode a column — so it is also the
 * one that has to be testable without a browser.
 */
import { parquetReadObjects, type FileMetaData } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { formatCellValue } from "@/common/parquetCellFormat";
import { asyncBufferFrom } from "@/common/parquetSchema";
import {
  createParquetDataReadSupport,
  openParquetFile,
  type ParquetColumnInfo,
} from "@/common/parquetReader";
import type {
  ParquetColumnProfile,
  ParquetColumnScan,
  ParquetEmptyShare,
  ParquetProfile,
  ParquetProfileState,
} from "@/common/parquetProfileTypes";
import type { ByteSource } from "@/common/byteSource";
import { cellSearchText } from "./parquetColumnScan";

/** The shapes hyparquet hands back for a statistics min/max. */
type MinMax = bigint | boolean | number | string | Date | Uint8Array;

/** Footer magic (4 bytes) plus the metadata length (4 bytes). Nothing else is needed up front. */
const PROFILE_TAIL_PROBE_BYTES = 8;

function formatExtreme(value: MinMax, type?: string): string {
  // Statistics carry raw values (often bytes for BYTE_ARRAY); project them with the same
  // declared-type-aware formatter as table cells and search keys.
  return formatCellValue(value, type);
}

function compareExtreme(left: MinMax, right: MinMax): number {
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    const length = Math.min(left.length, right.length);
    for (let index = 0; index < length; index++) {
      if (left[index] !== right[index]) return left[index] - right[index];
    }
    return left.length - right.length;
  }
  if (left instanceof Date && right instanceof Date) return left.getTime() - right.getTime();
  if (typeof left === "bigint" && typeof right === "bigint") {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "boolean" && typeof right === "boolean") {
    return Number(left) - Number(right);
  }
  if (typeof left === "string" && typeof right === "string") {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  // A writer that mixes shapes in one column is broken; compare text so it cannot throw.
  return formatExtreme(left).localeCompare(formatExtreme(right));
}

function pickExtreme(current: MinMax | undefined, candidate: MinMax, kind: "min" | "max"): MinMax {
  if (current === undefined) return candidate;
  const order = compareExtreme(candidate, current);
  if (kind === "min") return order < 0 ? candidate : current;
  return order > 0 ? candidate : current;
}

interface Aggregate {
  column: ParquetColumnInfo;
  /** Row groups whose column chunk existed at all. */
  groups: number;
  /** Row groups that carried a statistics struct for this column. */
  groupsWithStatistics: number;
  nulls: number;
  nullGroups: number;
  min?: MinMax;
  max?: MinMax;
}

function stateOf(aggregate: Aggregate, rowGroupCount: number): ParquetProfileState {
  if (aggregate.column.nested) return "nested";
  if (aggregate.groupsWithStatistics === 0) return "missing";
  return aggregate.groupsWithStatistics < rowGroupCount ? "partial" : "available";
}

/**
 * Aggregate per-row-group statistics into one answer per top-level column.
 *
 * A partial answer is reported as partial rather than summed into a total: three of ten row
 * groups is a fact about three row groups, and calling it "the column's nulls" would be a lie
 * the UI cannot detect.
 */
export function profileFromParquet(info: {
  metadata: FileMetaData;
  columns: ParquetColumnInfo[];
}): ParquetProfile {
  const rowGroups = info.metadata.row_groups ?? [];
  const rowCount = Number(info.metadata.num_rows ?? 0);
  const aggregates = new Map<string, Aggregate>();
  for (const column of info.columns) {
    aggregates.set(column.name, {
      column,
      groups: 0,
      groupsWithStatistics: 0,
      nulls: 0,
      nullGroups: 0,
    });
  }

  for (const group of rowGroups) {
    for (const chunk of group.columns) {
      const top = chunk.meta_data?.path_in_schema?.[0];
      const aggregate = top === undefined ? undefined : aggregates.get(top);
      // A nested column's statistics describe its leaves, not the value in a row.
      if (!aggregate || aggregate.column.nested) continue;
      aggregate.groups += 1;
      const stats = chunk.meta_data?.statistics;
      if (!stats) continue;
      aggregate.groupsWithStatistics += 1;
      if (stats.null_count !== undefined) {
        aggregate.nulls += Number(stats.null_count);
        aggregate.nullGroups += 1;
      }
      const min = stats.min_value ?? stats.min;
      const max = stats.max_value ?? stats.max;
      if (min !== undefined) {
        aggregate.min = pickExtreme(aggregate.min, min, "min");
      }
      if (max !== undefined) {
        aggregate.max = pickExtreme(aggregate.max, max, "max");
      }
    }
  }

  const columns: ParquetColumnProfile[] = [...aggregates.values()].map((aggregate) => {
    const state = stateOf(aggregate, rowGroups.length);
    const coversEveryGroup = aggregate.groupsWithStatistics === rowGroups.length;
    const profile: ParquetColumnProfile = {
      name: aggregate.column.name,
      type: aggregate.column.type,
      state,
      groupsWithStatistics: aggregate.groupsWithStatistics,
    };
    // A null count summed over some groups is still a fact about those groups; a *ratio*
    // against the whole file is not, so it is only offered when every group reported.
    if (aggregate.nullGroups > 0) profile.nullCount = aggregate.nulls;
    if (coversEveryGroup && aggregate.nullGroups === rowGroups.length && rowCount > 0) {
      profile.nullRatio = aggregate.nulls / rowCount;
    }
    if (aggregate.min !== undefined) {
      profile.min = formatExtreme(aggregate.min, aggregate.column.type);
    }
    if (aggregate.max !== undefined) {
      profile.max = formatExtreme(aggregate.max, aggregate.column.type);
    }
    return profile;
  });

  return {
    rowCount,
    rowGroupCount: rowGroups.length,
    columns,
    hasAnyStatistics: columns.some(
      (column) => column.state === "available" || column.state === "partial",
    ),
  };
}

/** Open the metadata through `source` and answer the profile. Reads no data page. */
export async function readParquetProfile(source: ByteSource): Promise<ParquetProfile> {
  const info = await openParquetFile(asyncBufferFrom(source), {
    // `8` is the footer magic plus the metadata length. hyparquet's default 512 KB tail fetch
    // would pull more than the file itself on anything small, which is exactly the byte count
    // this path is supposed to keep at zero.
    initialFetchSize: PROFILE_TAIL_PROBE_BYTES,
  });
  return profileFromParquet(info);
}

// ---------------------------------------------------------------- the scan
//
// Cardinality and top-N cannot come from statistics: they need the values. This is therefore a
// separate, opt-in request that decodes **one column** and reports how much of the file it
// covered. Everything about it is shaped by that cost.

/** Rows a scan visits before it stops. A prefix is reported as a prefix. */
export const PARQUET_SCAN_ROWS = 200_000;
/** Rows decoded per call; small enough that a 1M-row column never lands in memory at once. */
const PARQUET_SCAN_CHUNK = 25_000;
/** How many values the top-N keeps. */
const PARQUET_SCAN_TOP = 10;
/** Longest display text per value; a LIST whose JSON is 40 KB is not a useful top-N row. */
const PARQUET_SCAN_VALUE_CHARS = 120;
/** Distinct values tracked before the histogram stops growing (cardinality becomes a floor). */
const PARQUET_SCAN_MAX_VALUES = 200_000;

function scanDisplayText(value: unknown, type: string): string {
  const text = cellSearchText(value, type);
  return text.length > PARQUET_SCAN_VALUE_CHARS
    ? `${text.slice(0, PARQUET_SCAN_VALUE_CHARS)}…`
    : text;
}

/**
 * Count values of one column over a bounded prefix.
 *
 * Nulls and empty values are skipped rather than counted in top-N: letting `NULL` or `[]` win
 * every top-N makes the panel useless. They are still counted separately, because "no data"
 * is the quality signal the rail shows, and a LIST writes it as an empty array rather than a
 * NULL. `emptyRatio` is their combined share.
 */
export async function scanParquetColumn(
  source: ByteSource,
  name: string,
  options: { maxRows?: number; top?: number } = {},
): Promise<ParquetColumnScan> {
  const info = await openParquetFile(asyncBufferFrom(source), {
    initialFetchSize: PROFILE_TAIL_PROBE_BYTES,
  });
  const column = info.columns.find((candidate) => candidate.name === name);
  if (!column) {
    throw new Error(`no column named ${name}`);
  }

  const maxRows = Math.max(1, Math.min(options.maxRows ?? PARQUET_SCAN_ROWS, info.rowCount));
  const top = Math.max(1, options.top ?? PARQUET_SCAN_TOP);
  const counts = new Map<string, number>();
  let scanned = 0;
  let nulls = 0;
  let empties = 0;
  const support = createParquetDataReadSupport(info.metadata);

  while (scanned < maxRows) {
    const end = Math.min(scanned + PARQUET_SCAN_CHUNK, maxRows);
    const rows = await parquetReadObjects({
      file: info.file,
      metadata: info.metadata,
      // The whole point of this request: decode one column, not the row.
      columns: [name],
      rowStart: scanned,
      rowEnd: end,
      utf8: false,
      parsers: support.parsers,
      compressors,
    });
    support.repairRows(rows);
    for (const row of rows) {
      const value = row[name];
      if (value === null || value === undefined) {
        nulls += 1;
        continue;
      }
      if (isEmptyScanValue(value)) {
        empties += 1;
        continue;
      }
      const text = scanDisplayText(value, column.type);
      const current = counts.get(text);
      if (current !== undefined) counts.set(text, current + 1);
      else if (counts.size < PARQUET_SCAN_MAX_VALUES) counts.set(text, 1);
    }
    scanned = end;
  }

  const ranked = [...counts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, top)
    .map(([value, count]) => ({ value, count }));

  return {
    name,
    scanned,
    rowCount: info.rowCount,
    complete: scanned >= info.rowCount,
    distinct: counts.size,
    nulls,
    empties,
    emptyRatio: scanned > 0 ? (nulls + empties) / scanned : 0,
    top: ranked,
  };
}

/**
 * The rail-level batch scan: null-or-empty shares for several structured columns.
 *
 * The single-column scan above builds a histogram and a top-N because the panel needs them.
 * The rail only needs a count, so this path skips `toDisplayText`, the histogram and the sort;
 * it opens the footer once for every requested column and reads one column per chunk. A
 * multi-column `parquetReadObjects` call was measured slower than column-at-a-time on the
 * 1M-row fixture: the small per-chunk row count costs more than the saved round trips.
 * It is still bounded by `PARQUET_SCAN_ROWS`.
 */
export interface EmptyShareScanOptions {
  maxRows?: number;
  /** Aborted by a newer batch request or by the viewer closing. Checked between chunks. */
  signal?: AbortSignal;
  /** Called a handful of times, not per chunk: the rail only needs a progress number. */
  onProgress?: (scanned: number, total: number) => void;
}

export async function scanEmptyShares(
  source: ByteSource,
  names: string[],
  options: EmptyShareScanOptions = {},
): Promise<ParquetEmptyShare[]> {
  const info = await openParquetFile(asyncBufferFrom(source), {
    initialFetchSize: PROFILE_TAIL_PROBE_BYTES,
  });
  const requested = [...new Set(names)].filter((name) =>
    info.columns.some((column) => column.name === name),
  );
  if (requested.length === 0) throw new Error("no columns to scan");

  const rowCount = info.rowCount;
  const maxRows = Math.min(options.maxRows ?? PARQUET_SCAN_ROWS, rowCount);
  const totalSteps = maxRows * requested.length;
  const progressStep = Math.max(1, Math.floor(totalSteps / 10));
  const shares: ParquetEmptyShare[] = [];
  const support = createParquetDataReadSupport(info.metadata);
  let completed = 0;
  let reported = 0;

  for (const name of requested) {
    let scanned = 0;
    let nulls = 0;
    let empties = 0;
    while (scanned < maxRows) {
      if (options.signal?.aborted) throw new Error("scan cancelled");
      const end = Math.min(scanned + PARQUET_SCAN_CHUNK, maxRows);
      const rows = await parquetReadObjects({
        file: info.file,
        metadata: info.metadata,
        // One column per chunk: the same shape as the single-column scan, without its
        // histogram. The footer is already open, so this is one source for the whole batch.
        columns: [name],
        rowStart: scanned,
        rowEnd: end,
        utf8: false,
        parsers: support.parsers,
        compressors,
      });
      support.repairRows(rows);
      for (const row of rows) {
        const value = row[name];
        if (value === null || value === undefined) nulls += 1;
        else if (isEmptyScanValue(value)) empties += 1;
      }
      scanned = end;
      completed += rows.length;
      if (completed === totalSteps || completed - reported >= progressStep) {
        reported = completed;
        options.onProgress?.(completed, totalSteps);
      }
    }
    shares.push({
      name,
      scanned,
      rowCount,
      complete: scanned >= rowCount,
      nulls,
      empties,
      emptyRatio: scanned > 0 ? (nulls + empties) / scanned : 0,
    });
  }

  return shares;
}

/**
 * A value that carries no data even though it is not NULL. A LIST writer stores "no value"
 * as `[]` and a string writer may store `""`; both mean the same thing to a reader.
 */
function isEmptyScanValue(value: unknown): boolean {
  if (value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  if (value instanceof Uint8Array) return value.byteLength === 0;
  if (value instanceof Map) return value.size === 0;
  return false;
}
