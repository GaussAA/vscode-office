import assert from "node:assert/strict";
import { test } from "node:test";
import {
  normalizeParquetFilters,
  selectParquetPageRows,
  type ParquetColumnFilter,
} from "@/react/view/parquet/parquetPageFilter";

const rows = [
  { name: "Alpha", active: true, note: "one" },
  { name: "Beta", active: false, note: "two" },
  { name: "Alpine", active: true, note: "three" },
];

test("page projection: no active filter returns every row with original indexes", () => {
  const result = selectParquetPageRows(rows, 100, null);
  assert.deepEqual(result.rows, rows);
  assert.deepEqual(result.indexes, [0, 1, 2]);
});

test("page projection: keeps only absolute rows from the whole-file match set", () => {
  const result = selectParquetPageRows(rows, 100, new Set([104, 100, 102, 101]));
  assert.deepEqual(
    result.rows.map((row) => row.name),
    ["Alpha", "Beta", "Alpine"],
  );
  assert.deepEqual(result.indexes, [0, 1, 2]);
  const narrowed = selectParquetPageRows(rows, 100, new Set([100, 102]));
  assert.deepEqual(
    narrowed.rows.map((row) => row.name),
    ["Alpha", "Alpine"],
  );
  assert.deepEqual(narrowed.indexes, [0, 2]);
});

test("page projection: an empty whole-file result is a filtered empty page, not unfiltered", () => {
  assert.deepEqual(selectParquetPageRows(rows, 100, new Set()), { rows: [], indexes: [] });
  assert.deepEqual(selectParquetPageRows(rows, 100, new Set([50, 101])), {
    rows: [rows[1]],
    indexes: [1],
  });
});

test("filter rules: validation still normalizes trims, operator and duplicate columns", () => {
  const filters: ParquetColumnFilter[] = normalizeParquetFilters(
    [
      { column: "name", query: " Alpha " },
      { column: "name", query: "ignored duplicate" },
      { column: "missing", query: "x" },
      { column: "", query: "x" },
      { column: "note", query: "", operator: "empty" },
      { column: "active", query: "x", operator: "bogus" },
      null,
    ],
    ["name", "active", "note"],
  );
  assert.deepEqual(filters, [
    { column: "name", query: "Alpha", operator: "contains" },
    { column: "note", query: "", operator: "empty" },
  ]);
});
