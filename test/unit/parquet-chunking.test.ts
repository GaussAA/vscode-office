import assert from "node:assert/strict";
import test from "node:test";
import { ParquetSession } from "@/react/view/parquet/parquetSession";
import { chooseParquetChunkSize, createPrefetchBudget } from "@/react/view/parquet/parquetChunking";

const groups = (count: number, rows: number, bytes: number) => ({
  row_groups: Array.from({ length: count }, () => ({
    num_rows: BigInt(rows),
    total_byte_size: BigInt(bytes),
  })),
});

test("chunking: light files keep the 5,000-row default", () => {
  assert.equal(chooseParquetChunkSize(groups(10, 100_000, 10_000_000), 1_000_000), 5_000);
  // Six rows with small data still get a 5,000-row chunk, so page size is not capped at 6.
  assert.equal(chooseParquetChunkSize(groups(1, 6, 38_000), 6), 5_000);
  assert.equal(chooseParquetChunkSize(null, 100), 5_000);
});

test("chunking: a heavy small file aligns to its row group", () => {
  assert.equal(chooseParquetChunkSize(groups(1, 10, 50_000_000), 10), 10);
});

test("chunking: a heavy preview-like file aligns one chunk to one row group", () => {
  // 78 × 1,000 rows, ~4.8 GB uncompressed total (the 7.3.x preview.parquet shape).
  assert.equal(chooseParquetChunkSize(groups(78, 1_000, 61_500_000), 77_609), 1_000);
  // A rewritten file with 100-row groups should use 100-row chunks, not 5,000.
  assert.equal(chooseParquetChunkSize(groups(777, 100, 6_180_000), 77_609), 100);
});

test("chunking: heavy row groups larger than the default fall back to a byte budget", () => {
  const chunk = chooseParquetChunkSize(groups(4, 20_000, 1_000_000_000), 80_000);
  assert.ok(chunk >= 256 && chunk <= 5_000, `chunk ${chunk}`);
  assert.equal(chunk, 256); // 8 MB / 50 KB per row = 167, clamped up to the 256-row floor
});

test("chunking: prefetch budget allows small next chunks and refuses giant ones", () => {
  const metadata = {
    row_groups: [
      { num_rows: 1_000n, total_byte_size: 8_000_000n },
      { num_rows: 1_000n, total_byte_size: 5_000_000n },
      { num_rows: 1_000n, total_byte_size: 90_000_000n },
      { num_rows: 1_000n, total_byte_size: 660_000_000n },
    ],
  };
  const allow = createPrefetchBudget(metadata);
  assert.equal(allow(0, 1_000), true);
  assert.equal(allow(1_000, 2_000), true);
  assert.equal(allow(2_000, 3_000), false); // 90 MB > 48 MB
  assert.equal(allow(3_000, 4_000), false); // 660 MB
  assert.equal(allow(0, 5_000), false); // spans everything
});

test("session: prefetch gate stops speculative warm but explicit page reads still load", async () => {
  const calls: Array<[number, number]> = [];
  const source = {
    rowCount: 3_000,
    async readRows(start: number, end: number) {
      calls.push([start, end]);
      return Array.from({ length: end - start }, (_, index) => ({ id: start + index }));
    },
  };
  const session = new ParquetSession(source, {
    pageSize: 50,
    chunkSize: 1_000,
    shouldPrefetchChunk: (start) => start < 2_000,
  });
  await session.showPage(0);
  session.prefetch(1); // current chunk (0) is warm; next is chunk 1 (1000..2000), allowed
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(calls, [
    [0, 1_000],
    [1_000, 2_000],
  ]);
  // Warm chunk 2 would be refused; showing a page in chunk 2 still reads it explicitly.
  await session.showPage(40); // rows 2000..2050
  assert.deepEqual(calls, [
    [0, 1_000],
    [1_000, 2_000],
    [2_000, 3_000],
  ]);
});
