/**
 * Column-filter vocabulary and matching rules shared by the webview's page filter and the
 * host's whole-file scan. Keeping the predicate here means both sides agree on trimming,
 * case folding and the empty/not-empty operators.
 */
export type ParquetFilterOperator = "contains" | "equals" | "notContains" | "empty" | "notEmpty";

export const PARQUET_FILTER_OPERATORS: readonly ParquetFilterOperator[] = [
  "contains",
  "equals",
  "notContains",
  "empty",
  "notEmpty",
];

/** One column-value filter. Filters combine with AND. */
export interface ParquetColumnFilter {
  column: string;
  query: string;
  /** Absent in entries persisted before operators existed; treated as `contains`. */
  operator?: ParquetFilterOperator;
}

export const MAX_PARQUET_FILTER_QUERY_CHARS = 200;
export const LONG_TEXT_FILTER_CHARS = 1_000_000;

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

/** The same display-text predicate the page filter applies to an already-loaded cell. */
export function parquetCellMatches(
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
