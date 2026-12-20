import { formatCellValue } from "@/common/parquetCellFormat";
import type { ParquetColumnInfo } from "@/common/parquetReader";
import type { ParquetRow } from "./parquetSession";

export type ParquetFilterOperator = "contains" | "equals" | "notContains" | "empty" | "notEmpty";

export const PARQUET_FILTER_OPERATORS: readonly ParquetFilterOperator[] = [
  "contains",
  "equals",
  "notContains",
  "empty",
  "notEmpty",
];

/** One column-value filter. Filters combine with AND and apply to the loaded page only. */
export interface ParquetColumnFilter {
  column: string;
  query: string;
  /** Absent in entries persisted before operators existed; treated as `contains`. */
  operator?: ParquetFilterOperator;
}

export interface FilteredParquetPage {
  rows: ParquetRow[];
  /** Original page-local indexes, parallel to rows. */
  indexes: number[];
}

export const MAX_PARQUET_FILTER_QUERY_CHARS = 200;
const LONG_TEXT_FILTER_CHARS = 1_000_000;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Validate persisted filters and keep one filter per column, in first-seen order. */
export function normalizeParquetFilters(
  value: unknown,
  columnNames?: readonly string[],
): ParquetColumnFilter[] {
  if (!Array.isArray(value)) return [];
  const known = columnNames ? new Set(columnNames) : null;
  const seen = new Set<string>();
  const filters: ParquetColumnFilter[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const { column, query, operator } = item as {
      column?: unknown;
      query?: unknown;
      operator?: unknown;
    };
    if (typeof column !== "string" || typeof query !== "string") continue;
    if (
      operator !== undefined &&
      (typeof operator !== "string" ||
        !PARQUET_FILTER_OPERATORS.includes(operator as ParquetFilterOperator))
    ) {
      continue;
    }
    const resolved = (operator as ParquetFilterOperator | undefined) ?? "contains";
    const trimmed = query.trim();
    const emptyOperator = resolved === "empty" || resolved === "notEmpty";
    if (!column || (!emptyOperator && !trimmed)) continue;
    if (!emptyOperator && trimmed.length > MAX_PARQUET_FILTER_QUERY_CHARS) continue;
    if (known && !known.has(column)) continue;
    if (seen.has(column)) continue;
    seen.add(column);
    filters.push({ column, query: emptyOperator ? "" : trimmed, operator: resolved });
  }
  return filters;
}

function cellMatches(
  text: string,
  needle: string,
  pattern: RegExp | null,
  operator: ParquetFilterOperator,
): boolean {
  if (operator === "empty") return text.trim() === "";
  if (operator === "notEmpty") return text.trim() !== "";
  // Lowercasing a 458 MB cell would allocate another 458 MB on every keystroke. Long text
  // keeps the same case-insensitive intent via a regex scan without the string copy.
  const contains =
    text.length > LONG_TEXT_FILTER_CHARS
      ? (pattern?.test(text) ?? false)
      : text.toLowerCase().includes(needle);
  if (operator === "contains") return contains;
  if (operator === "notContains") return !contains;
  return text.length > LONG_TEXT_FILTER_CHARS
    ? (pattern?.test(text) ?? false)
    : text.toLowerCase() === needle;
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
      const text = formatCellValue(row[column.name], column.type);
      return cellMatches(text, needle, pattern, operator);
    });
    if (!matches) return;
    keptRows.push(row);
    indexes.push(index);
  });
  return { rows: keptRows, indexes };
}
