import { formatCellValue } from "@/common/parquetCellFormat";
import type { ParquetColumnInfo } from "@/common/parquetReader";
import { isLargeText, largeTextToString, type LargeText } from "@/common/largeText";
import {
  normalizeParquetFilters,
  parquetCellMatches,
  type ParquetColumnFilter,
  type ParquetFilterOperator,
} from "@/common/parquetFilter";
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

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function largeTextCellMatches(
  value: LargeText,
  needle: string,
  pattern: RegExp | null,
  operator: ParquetFilterOperator,
): boolean {
  if (operator === "empty") return value.length === 0;
  if (operator === "notEmpty") return value.length > 0;
  if (operator === "equals") {
    // A query is capped at 200 characters, so a multi-megabyte string can never equal it.
    return value.length <= needle.length && largeTextToString(value).toLowerCase() === needle;
  }
  let found = false;
  let carry = "";
  for (const chunk of value.chunks) {
    const window = carry + chunk;
    if (pattern ? pattern.test(window) : window.toLowerCase().includes(needle)) {
      found = true;
      break;
    }
    carry = needle.length > 1 ? window.slice(-(needle.length - 1)) : "";
  }
  return operator === "contains" ? found : !found;
}

/**
 * Apply column filters to the rows of one already-loaded page. The caller keeps file paging
 * unchanged: this is deliberately a page-local filter, not a whole-file predicate.
 */
export function filterParquetPage(
  rows: readonly ParquetRow[],
  columns: readonly ParquetColumnInfo[],
  rawFilters: readonly ParquetColumnFilter[],
): FilteredParquetPage {
  const filters = normalizeParquetFilters(
    rawFilters,
    columns.map((column) => column.name),
  );
  if (filters.length === 0) {
    return { rows: [...rows], indexes: rows.map((_, index) => index) };
  }
  const active: {
    column: ParquetColumnInfo;
    needle: string;
    pattern: RegExp | null;
    operator: ParquetFilterOperator;
  }[] = [];
  for (const filter of filters) {
    const column = columns.find((candidate) => candidate.name === filter.column);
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
    return { rows: [...rows], indexes: rows.map((_, index) => index) };
  }
  const keptRows: ParquetRow[] = [];
  const indexes: number[] = [];
  rows.forEach((row, index) => {
    const matches = active.every(({ column, needle, pattern, operator }) => {
      const value = row[column.name];
      if (isLargeText(value)) return largeTextCellMatches(value, needle, pattern, operator);
      const text = formatCellValue(value, column.type);
      return parquetCellMatches(text, needle, pattern, operator);
    });
    if (!matches) return;
    keptRows.push(row);
    indexes.push(index);
  });
  return { rows: keptRows, indexes };
}
