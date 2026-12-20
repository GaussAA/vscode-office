import assert from "node:assert/strict";
import { test } from "node:test";
import type { ParquetColumnInfo } from "@/common/parquetReader";
import {
  filterParquetPage,
  normalizeParquetFilters,
  type ParquetColumnFilter,
} from "@/react/view/parquet/parquetPageFilter";

const columns: ParquetColumnInfo[] = [
  { name: "name", type: "STRING", category: "string", nested: false },
  { name: "active", type: "BOOLEAN", category: "bool", nested: false },
  { name: "note", type: "STRING", category: "string", nested: false },
];

const rows = [
  { name: "Alpha", active: true, note: "one" },
  { name: "Beta", active: false, note: "two" },
  { name: "Alpine", active: true, note: "three" },
];

test("page filter: no active filters returns every row with original indexes", () => {
  const result = filterParquetPage(rows, columns, []);
  assert.deepEqual(result.rows, rows);
  assert.deepEqual(result.indexes, [0, 1, 2]);
});

test("page filter: contains is case-insensitive and multiple columns AND", () => {
  const filters: ParquetColumnFilter[] = [
    { column: "name", query: "ALP" },
    { column: "active", query: "true" },
  ];
  const result = filterParquetPage(rows, columns, filters);
  assert.deepEqual(
    result.rows.map((row) => row.name),
    ["Alpha", "Alpine"],
  );
  assert.deepEqual(result.indexes, [0, 2]);
});

test("page filter: unknown columns are ignored and invalid persisted shapes are dropped", () => {
  assert.deepEqual(
    normalizeParquetFilters(
      [
        { column: "name", query: " Alpha " },
        { column: "name", query: "ignored duplicate" },
        { column: "missing", query: "x" },
        { column: "", query: "x" },
        { column: "note", query: "" },
        { column: "active", query: "x", operator: "bogus" },
        null,
      ],
      ["name", "active", "note"],
    ),
    [{ column: "name", query: "Alpha", operator: "contains" }],
  );
  assert.deepEqual(
    filterParquetPage(rows, columns, [{ column: "missing", query: "x" }]).rows,
    rows,
  );
});

test("page filter: long text uses the regex fallback without a full lowercase copy", () => {
  const huge = `${"x".repeat(1_000_000)} Needle at the end`;
  const result = filterParquetPage([{ name: "small", active: true, note: huge }], columns, [
    { column: "note", query: "needle" },
  ]);
  assert.equal(result.rows.length, 1);
  assert.deepEqual(result.indexes, [0]);
});

test("page filter: equals, notContains, empty and notEmpty operators", () => {
  const mixed = [
    { name: "Alpha", active: true, note: null },
    { name: "", active: false, note: "   " },
    { name: "Beta", active: true, note: "two" },
  ];
  const names = (operator: ParquetColumnFilter["operator"], query = "") =>
    filterParquetPage(mixed, columns, [{ column: "name", query, operator }]).indexes;
  assert.deepEqual(names("equals", "alpha"), [0]);
  assert.deepEqual(names("notContains", "alp"), [1, 2]);
  assert.deepEqual(
    filterParquetPage(mixed, columns, [{ column: "note", query: "", operator: "empty" }]).indexes,
    [0, 1],
  );
  assert.deepEqual(
    filterParquetPage(mixed, columns, [{ column: "note", query: "", operator: "notEmpty" }])
      .indexes,
    [2],
  );
  assert.deepEqual(
    normalizeParquetFilters(
      [
        { column: "note", query: "", operator: "empty" },
        { column: "name", query: "alpha", operator: "equals" },
        { column: "note", query: "", operator: "notEmpty" },
      ],
      ["name", "note"],
    ),
    [
      { column: "note", query: "", operator: "empty" },
      { column: "name", query: "alpha", operator: "equals" },
    ],
  );
});
