import type { ParquetRow } from "./parquetSession";

export {
  MAX_PARQUET_FILTER_QUERY_CHARS,
  PARQUET_FILTER_OPERATORS,
  normalizeParquetFilters,
} from "@/common/parquetFilter";
export type { ParquetColumnFilter, ParquetFilterOperator } from "@/common/parquetFilter";

export interface FilteredParquetPage {
  rows: ParquetRow[];
  /** Original page-local indexes, parallel to rows. */
  indexes: number[];
}

/**
 * Project one already-loaded file page through the current whole-file matching rows.
 *
 * `activeRows === null` means no row filter is active; an empty set means the whole-file
 * filter found nothing (the caller shows the filtered-empty state). Row numbers stay
 * absolute, so the footer and the grid's ordinal column continue to describe the file.
 */
export function selectParquetPageRows(
  rows: readonly ParquetRow[],
  loadedStart: number,
  activeRows: ReadonlySet<number> | null,
): FilteredParquetPage {
  if (activeRows === null) {
    return { rows: [...rows], indexes: rows.map((_, index) => index) };
  }
  const keptRows: ParquetRow[] = [];
  const indexes: number[] = [];
  rows.forEach((row, index) => {
    if (!activeRows.has(loadedStart + index)) return;
    keptRows.push(row);
    indexes.push(index);
  });
  return { rows: keptRows, indexes };
}
