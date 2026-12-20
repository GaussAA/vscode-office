import assert from "node:assert/strict";
import test from "node:test";
import {
  createLargeTextPlaceholder,
  isLargeText,
  largeTextToString,
  splitLargeTextRows,
} from "@/common/largeText";
import { formatCellValue } from "@/common/parquetCellFormat";
import { filterParquetPage } from "@/react/view/parquet/parquetPageFilter";
import type { ParquetColumnInfo } from "@/common/parquetReader";

test("large text: placeholder splits into bounded chunks and keeps a preview", () => {
  const value = "abcdefghij";
  const split = createLargeTextPlaceholder(value, 7, 5, 4);
  assert.ok(split);
  assert.equal(split.placeholder.id, 7);
  assert.equal(split.placeholder.length, value.length);
  assert.equal(split.placeholder.preview, value);
  assert.equal(split.placeholder.chunkCount, 3);
  assert.deepEqual(split.placeholder.chunks, []);
  assert.deepEqual(split.chunks, ["abcd", "efgh", "ij"]);
  assert.equal(isLargeText(split.placeholder), true);
  assert.equal(isLargeText(value), false);
  assert.equal(formatCellValue(split.placeholder), value);
  const filled = { ...split.placeholder, chunks: split.chunks };
  assert.equal(largeTextToString(filled), value);
});

test("large text: rows replace only large strings, including nested plain values", () => {
  let id = 0;
  const small = "ok";
  const big = "x".repeat(20);
  const bytes = new Uint8Array([1, 2, 3]);
  const original = [
    { small, big, nested: { values: [big, bytes] }, untouched: { count: 2 } },
    { plain: true },
  ];
  const split = splitLargeTextRows(original, () => ++id, { threshold: 10, chunkChars: 8 });
  assert.equal(split.pending.length, 2);
  assert.equal(split.rows[0].small, small);
  assert.equal(split.rows[1], original[1], "a row with nothing large keeps its identity");
  const placeholder = split.rows[0].big;
  assert.ok(isLargeText(placeholder));
  assert.equal(placeholder.length, 20);
  assert.equal(placeholder.chunkCount, 3);
  assert.deepEqual(
    split.pending.map((entry) => entry.chunks.join("")),
    [big, big],
  );
  const nested = split.rows[0].nested as { values: unknown[] };
  assert.equal(nested.values[1], bytes);
});

test("large text: page filter scans chunks without joining for contains and notContains", () => {
  const big = "x".repeat(20) + "needle" + "y".repeat(20);
  const placeholder = createLargeTextPlaceholder(big, 1, 10, 8);
  assert.ok(placeholder);
  const value = { ...placeholder.placeholder, chunks: placeholder.chunks };
  const columns: ParquetColumnInfo[] = [
    { name: "text", type: "STRING", nested: false } as ParquetColumnInfo,
  ];
  const rows = [{ text: value }];
  const contains = filterParquetPage(rows, columns, [
    { column: "text", query: "needle", operator: "contains" },
  ]);
  assert.equal(contains.rows.length, 1);
  const notContains = filterParquetPage(rows, columns, [
    { column: "text", query: "needle", operator: "notContains" },
  ]);
  assert.equal(notContains.rows.length, 0);
  const empty = filterParquetPage(rows, columns, [
    { column: "text", query: "", operator: "empty" },
  ]);
  assert.equal(empty.rows.length, 0);
});
