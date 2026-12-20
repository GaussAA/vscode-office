/**
 * Whole-file search for the parquet viewer.
 *
 * The old implementation walked the file in 5000-row batches, calling
 * `parquetReadObjects` once per batch. hyparquet cannot random-access inside a row group
 * without an offset index, so every batch re-decoded the whole data page that contained
 * it: a 1M-row file (a single PyArrow-default row group) meant ~200 batches × one page of
 * every column. Measured: 28 s for 5 columns, 40 s for 60.
 *
 * A full-file search has to touch every value once anyway, so this decodes each column
 * once, page by page, and records the hit *rows* in a bitset. The work is now the
 * theoretical minimum (one pass), memory is one column plus one byte per row, and the
 * result is still "the first N matching rows in row order".
 *
 * Nested columns (LIST/MAP/STRUCT) are the exception: their physical pages are values,
 * not rows, so a page cannot be mapped back to a row index. Those go through the assembled
 * row reader in chunks — a few such columns are normal, and their cost is no worse than the
 * old batch loop.
 */
import type { ParquetFileInfo } from "@/common/parquetReader";
import { PARQUET_SEARCH_MAX_ROWS } from "@/common/parquetSearchTypes";
import { cellSearchText, PROGRESS_INTERVAL_MS, scanParquetColumn } from "./parquetColumnScan";

export interface ParquetSearchOptions {
  /** Rows kept in the result; earlier rows win. Defaults to 5,000. */
  maxRows?: number;
  /** Absolute top-level column positions to scan; omitted means every column. */
  columns?: number[];
  isCancelled?: () => boolean;
  onProgress?: (scanned: number, matches: number) => void;
}

export interface ParquetSearchResult {
  /** Matching row indexes in ascending order, at most `maxRows` of them. */
  rows: number[];
  /**
   * Column index of the first value that matched, parallel to `rows`. "Which column" is half
   * the answer: a hit on column 47 of 60 is invisible when the table only scrolls rows.
   */
  columns: number[];
  /** True when the file matched more rows than were kept. */
  capped: boolean;
  cancelled: boolean;
  /** Rows examined; the whole file unless cancelled. */
  scanned: number;
}

/** Thrown from the page callback to stop a read that is already in flight. */
class SearchCancelled extends Error {
  constructor() {
    super("parquet search cancelled");
    this.name = "SearchCancelled";
  }
}

const DEFAULT_MAX_ROWS = PARQUET_SEARCH_MAX_ROWS;

/**
 * Search every column for `query`, case-insensitively, as display text.
 *
 * A row matches when any of its columns contains the query — the same rule the table's
 * per-cell rendering uses (`formatCellValue`), so a hit always has visible text.
 */
export async function searchParquetValues(
  info: Pick<ParquetFileInfo, "file" | "metadata" | "columns" | "rowCount">,
  query: string,
  options: ParquetSearchOptions = {},
): Promise<ParquetSearchResult> {
  const needle = query.trim().toLowerCase();
  const rowCount = Math.max(0, info.rowCount);
  const maxRows = Math.max(1, options.maxRows ?? DEFAULT_MAX_ROWS);
  if (!needle || rowCount === 0) {
    return { rows: [], columns: [], capped: false, cancelled: false, scanned: 0 };
  }

  const hits = new Uint8Array(rowCount);
  /** First matching column per row, stored 1-based so 0 can mean "nothing recorded". */
  const hitColumns = new Uint16Array(rowCount);
  let matches = 0;
  const mark = (row: number, columnIndex: number) => {
    if (row < 0 || row >= rowCount || hits[row]) return;
    hits[row] = 1;
    hitColumns[row] = Math.min(0xffff, columnIndex + 1);
    matches++;
  };

  const targets = options.columns
    ? [...new Set(options.columns)]
        .filter((index) => Number.isInteger(index) && index >= 0 && index < info.columns.length)
        .map((index) => ({ index, column: info.columns[index] }))
    : info.columns.map((column, index) => ({ index, column }));

  const columnCount = Math.max(1, targets.length);
  let lastProgress = 0;
  const report = (scannedColumn: number, withinColumn: number, force = false) => {
    if (!options.onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgress < PROGRESS_INTERVAL_MS) return;
    lastProgress = now;
    const fraction = (scannedColumn + Math.min(1, Math.max(0, withinColumn))) / columnCount;
    options.onProgress(Math.round(fraction * rowCount), matches);
  };

  const cancelled = () => options.isCancelled?.() === true;
  const checkCancelled = () => {
    if (cancelled()) throw new SearchCancelled();
  };

  let stopped = false;
  try {
    for (let order = 0; order < targets.length; order++) {
      checkCancelled();
      const { index, column } = targets[order];
      await scanParquetColumn(info.file, info.metadata, column, {
        rowCount,
        checkCancelled,
        onRow: (row) => report(order, row / Math.max(1, rowCount)),
        onMatch: (row) => mark(row, index),
        matches: (value) => cellSearchText(value, column.type).toLowerCase().includes(needle),
      });
      report(order + 1, 0, true);
    }
  } catch (error) {
    if (error instanceof SearchCancelled) stopped = true;
    else throw error;
  }

  const rows: number[] = [];
  const columns: number[] = [];
  for (let row = 0; row < rowCount && rows.length < maxRows; row++) {
    if (hits[row]) {
      rows.push(row);
      columns.push(hitColumns[row] - 1);
    }
  }
  options.onProgress?.(rowCount, matches);

  return {
    rows,
    columns,
    capped: matches > rows.length,
    cancelled: stopped || cancelled(),
    scanned: stopped ? 0 : rowCount,
  };
}
