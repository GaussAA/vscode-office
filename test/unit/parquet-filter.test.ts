import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { parquetWriteBuffer } from "hyparquet-writer";
import { openParquetFile } from "@/common/parquetReader";
import { filterParquetValues } from "@/service/parquetFilter";

function generated() {
  const buffer = parquetWriteBuffer({
    columnData: [
      { name: "id", data: Int32Array.from([1, 2, 3, 4, 5]), type: "INT32" },
      { name: "name", data: ["alpha", "beta", "gamma", "alpha-2", "delta"], type: "STRING" },
      { name: "note", data: ["x", "needle-here", "y", "z", "needle-too"], type: "STRING" },
      { name: "blank", data: ["", "", "x", "", "y"], type: "STRING" },
    ],
  });
  return openParquetFile(buffer);
}

const NESTED_FIXTURE = new URL("../fixtures/parquet-list-column.parquet", import.meta.url);

async function nested() {
  const buffer = await readFile(NESTED_FIXTURE);
  return openParquetFile(
    buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength),
  );
}

test("filter: contains, equals and notContains follow the page-filter semantics", async () => {
  const info = await generated();
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "name", query: "alpha", operator: "contains" }]))
      .rows,
    [0, 3],
  );
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "name", query: "alpha", operator: "equals" }]))
      .rows,
    [0],
  );
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "name", query: "alpha", operator: "notContains" }]))
      .rows,
    [1, 2, 4],
  );
});

test("filter: empty/notEmpty and display-text numeric matching work over the whole file", async () => {
  const info = await generated();
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "blank", query: "", operator: "empty" }])).rows,
    [0, 1, 3],
  );
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "blank", query: "", operator: "notEmpty" }])).rows,
    [2, 4],
  );
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "id", query: "3", operator: "contains" }])).rows,
    [2],
  );
});

test("filter: multiple columns combine with AND and skip unknown columns", async () => {
  const info = await generated();
  const result = await filterParquetValues(info, [
    { column: "name", query: "alpha", operator: "contains" },
    { column: "id", query: "4", operator: "contains" },
    { column: "missing", query: "x", operator: "contains" },
  ]);
  assert.deepEqual(result.rows, [3]);
  assert.equal(result.capped, false);
  assert.equal(result.scanned, info.rowCount);
});

test("filter: caps the returned indexes and reports cancellation", async () => {
  const info = await generated();
  const capped = await filterParquetValues(
    info,
    [{ column: "name", query: "a", operator: "contains" }],
    { maxRows: 2 },
  );
  assert.deepEqual(capped.rows, [0, 1]);
  assert.equal(capped.capped, true);

  const cancelled = await filterParquetValues(
    info,
    [{ column: "name", query: "a", operator: "contains" }],
    { isCancelled: () => true },
  );
  assert.equal(cancelled.cancelled, true);
  assert.deepEqual(cancelled.rows, []);
});

test("filter: nested columns are scanned through assembled rows", async () => {
  const info = await nested();
  const result = await filterParquetValues(info, [
    { column: "meta", query: "ko", operator: "contains" },
  ]);
  assert.deepEqual(result.rows, [0, 4]);
  assert.equal(result.scanned, info.rowCount);
});
