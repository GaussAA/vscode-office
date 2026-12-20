/**
 * Whole-file column filtering for parquet.
 *
 * The page filter only sees rows already in memory. This service runs on the host for the
 * explicit "whole file" scope: it scans each filtered column once, intersects the matching
 * row indexes with AND, and returns the matching rows in ascending order (capped). Flat
 * columns are read page by page; nested columns use assembled row chunks, like search.
 */
import {
  normalizeParquetFilters,
  parquetCellMatches,
  type ParquetColumnFilter,
  type ParquetFilterOperator,
} from "@/common/parquetFilter";
import { PARQUET_FILTER_MAX_MATCHES } from "@/common/parquetFilterTypes";
import type { ParquetColumnInfo, ParquetFileInfo } from "@/common/parquetReader";
import { cellSearchText, PROGRESS_INTERVAL_MS, scanParquetColumn } from "./parquetColumnScan";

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
      await scanParquetColumn(info.file, info.metadata, filter.column, {
        rowCount,
        checkCancelled,
        onRow: (row) => report(row),
        onMatch: (row) => {
          columnHits[row] = 1;
        },
        matches: (value, row) =>
          hits[row] === 1 &&
          parquetCellMatches(
            cellSearchText(value, filter.column.type),
            filter.needle,
            filter.pattern,
            filter.operator,
          ),
      });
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
