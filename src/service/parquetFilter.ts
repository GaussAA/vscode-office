/**
 * Whole-file column filtering for parquet.
 *
 * The page filter only sees rows already in memory. This service runs on the host for the
 * explicit "whole file" scope: it scans each filtered column once, intersects the matching
 * row indexes with AND, and returns the matching rows in ascending order (capped). Flat
 * columns are read page by page; nested columns use assembled row chunks, like search.
 */
import { parquetRead, parquetReadObjects, type AsyncBuffer, type FileMetaData } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import {
  normalizeParquetFilters,
  parquetCellMatches,
  type ParquetColumnFilter,
  type ParquetFilterOperator,
} from "@/common/parquetFilter";
import { PARQUET_FILTER_MAX_MATCHES } from "@/common/parquetFilterTypes";
import type { ParquetColumnInfo, ParquetFileInfo } from "@/common/parquetReader";
import { cellSearchText } from "./parquetSearch";

const NESTED_CHUNK_ROWS = 20_000;
const PROGRESS_INTERVAL_MS = 100;

export interface ParquetFilterOptions {
  maxRows?: number;
  isCancelled?: () => boolean;
  onProgress?: (scanned: number, matches: number) => void;
}

export interface ParquetFilterResult {
  /** Matching row indexes in ascending order, at most `maxRows`. */
  rows: number[];
  /** True when the file matched more rows than were kept. */
  capped: boolean;
  cancelled: boolean;
  /** Rows examined; the whole file unless cancelled. */
  scanned: number;
}

class FilterCancelled extends Error {
  constructor() {
    super("parquet filter cancelled");
    this.name = "FilterCancelled";
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface ActiveFilter {
  column: ParquetColumnInfo;
  needle: string;
  pattern: RegExp | null;
  operator: ParquetFilterOperator;
}

interface ScanHooks {
  rowCount: number;
  hits: Uint8Array;
  columnHits: Uint8Array;
  checkCancelled: () => void;
  onRow: (row: number) => void;
}

async function scanFlatColumn(
  file: AsyncBuffer,
  metadata: FileMetaData,
  filter: ActiveFilter,
  hooks: ScanHooks,
): Promise<void> {
  let lastRow = -1;
  await parquetRead({
    file,
    metadata,
    columns: [filter.column.name],
    compressors,
    onPage: ({ columnData, rowStart }) => {
      hooks.checkCancelled();
      for (let offset = 0; offset < columnData.length; offset++) {
        const row = rowStart + offset;
        if (row < 0 || row >= hooks.rowCount || !hooks.hits[row]) continue;
        const text = cellSearchText(columnData[offset], filter.column.type);
        if (parquetCellMatches(text, filter.needle, filter.pattern, filter.operator)) {
          hooks.columnHits[row] = 1;
        }
      }
      if (rowStart !== lastRow) {
        lastRow = rowStart;
        hooks.onRow(rowStart);
      }
    },
  });
}

async function scanNestedColumn(
  file: AsyncBuffer,
  metadata: FileMetaData,
  filter: ActiveFilter,
  hooks: ScanHooks,
): Promise<void> {
  for (let start = 0; start < hooks.rowCount; start += NESTED_CHUNK_ROWS) {
    hooks.checkCancelled();
    const end = Math.min(hooks.rowCount, start + NESTED_CHUNK_ROWS);
    const rows = await parquetReadObjects({
      file,
      metadata,
      columns: [filter.column.name],
      rowStart: start,
      rowEnd: end,
      rowFormat: "object",
      compressors,
    });
    for (let offset = 0; offset < rows.length; offset++) {
      const row = start + offset;
      if (!hooks.hits[row]) continue;
      const text = cellSearchText(rows[offset][filter.column.name], filter.column.type);
      if (parquetCellMatches(text, filter.needle, filter.pattern, filter.operator)) {
        hooks.columnHits[row] = 1;
      }
    }
    hooks.onRow(end);
  }
}

/**
 * Scan the whole file for rows satisfying every filter (AND), in the same display-text
 * semantics as the page filter.
 */
export async function filterParquetValues(
  info: Pick<ParquetFileInfo, "file" | "metadata" | "columns" | "rowCount">,
  rawFilters: readonly ParquetColumnFilter[],
  options: ParquetFilterOptions = {},
): Promise<ParquetFilterResult> {
  const rowCount = Math.max(0, info.rowCount);
  const maxRows = Math.max(1, options.maxRows ?? PARQUET_FILTER_MAX_MATCHES);
  const filters = normalizeParquetFilters(
    rawFilters,
    info.columns.map((column) => column.name),
  );
  if (filters.length === 0 || rowCount === 0) {
    return { rows: [], capped: false, cancelled: false, scanned: 0 };
  }

  const active: ActiveFilter[] = [];
  for (const filter of filters) {
    const column = info.columns.find((candidate) => candidate.name === filter.column);
    if (!column) continue;
    const operator = filter.operator ?? "contains";
    if (operator === "empty" || operator === "notEmpty") {
      active.push({ column, needle: "", pattern: null, operator });
      continue;
    }
    const needle = filter.query.toLowerCase();
    const pattern = new RegExp(
      operator === "equals" ? `^${escapeRegExp(needle)}$` : escapeRegExp(needle),
      "i",
    );
    active.push({ column, needle, pattern, operator });
  }
  if (active.length === 0) {
    return { rows: [], capped: false, cancelled: false, scanned: 0 };
  }

  const hits = new Uint8Array(rowCount);
  hits.fill(1);
  let candidates = rowCount;
  let lastProgress = 0;
  const cancelled = () => options.isCancelled?.() === true;
  const checkCancelled = () => {
    if (cancelled()) throw new FilterCancelled();
  };
  const report = (withinColumn: number, force = false) => {
    if (!options.onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgress < PROGRESS_INTERVAL_MS) return;
    lastProgress = now;
    options.onProgress(withinColumn, candidates);
  };

  let stopped = false;
  try {
    for (let order = 0; order < active.length && candidates > 0; order++) {
      checkCancelled();
      const filter = active[order];
      const columnHits = new Uint8Array(rowCount);
      const hooks: ScanHooks = {
        rowCount,
        hits,
        columnHits,
        checkCancelled,
        onRow: (row) => report(row),
      };
      if (filter.column.nested) {
        await scanNestedColumn(info.file, info.metadata, filter, hooks);
      } else {
        await scanFlatColumn(info.file, info.metadata, filter, hooks);
      }
      for (let row = 0; row < rowCount; row++) {
        if (hits[row] && !columnHits[row]) {
          hits[row] = 0;
          candidates--;
        }
      }
      report(rowCount, true);
    }
  } catch (error) {
    if (error instanceof FilterCancelled) stopped = true;
    else throw error;
  }

  if (stopped || cancelled()) {
    return { rows: [], capped: false, cancelled: true, scanned: 0 };
  }
  const rows: number[] = [];
  for (let row = 0; row < rowCount && rows.length < maxRows; row++) {
    if (hits[row]) rows.push(row);
  }
  options.onProgress?.(rowCount, candidates);
  return { rows, capped: candidates > rows.length, cancelled: false, scanned: rowCount };
}
