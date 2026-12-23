import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parquetWriteBuffer } from "hyparquet-writer";
import {
  columnScanFixture,
  emptySharesFixture,
  filterFixture,
  profileFixture,
  searchFixture,
} from "../../scripts/ui-verify/parquet-search-host";

/**
 * The UI fake host must answer from the fixture it serves, not from constants. These tests pin
 * the adapter it uses (the same services as the extension host) to independently known values,
 * so switching it back to canned per-column answers turns them red.
 */

async function withFixture(bytes: Uint8Array, run: (path: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "ovp-ui-host-"));
  const path = join(dir, "fixture.parquet");
  writeFileSync(path, bytes);
  try {
    await run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function mixedShape(): Uint8Array {
  return new Uint8Array(
    parquetWriteBuffer({
      columnData: [
        { name: "id", data: Int32Array.from([1, 2, 3, 4, 5, 6]), type: "INT32" },
        { name: "label", data: ["a", "b", "a", "a", null, "b"], type: "STRING", nullable: true },
        { name: "note", data: ["x", "y", "x", "y", "x", "y"], type: "STRING" },
      ],
    }),
  );
}

test("ui host: profile and scan are projections of the fixture's own values", async () => {
  await withFixture(mixedShape(), async (path) => {
    const { profile } = await profileFixture(path);
    assert.ok(profile, "the fixture must produce a profile");
    assert.equal(profile.rowCount, 6);
    assert.equal(profile.rowGroupCount, 1);
    const labelProfile = profile.columns.find((column) => column.name === "label");
    assert.equal(labelProfile?.state, "available");
    assert.equal(labelProfile?.nullCount, 1);
    assert.equal(labelProfile?.nullRatio, 1 / 6);

    const { scan } = await columnScanFixture(path, "label");
    assert.ok(scan, "the fixture must produce a scan");
    assert.equal(scan.name, "label");
    assert.equal(scan.scanned, 6);
    assert.equal(scan.rowCount, 6);
    assert.equal(scan.complete, true);
    assert.equal(scan.distinct, 2, "nulls are not distinct values");
    assert.equal(scan.nulls, 1);
    assert.equal(scan.empties, 0);
    assert.equal(scan.emptyRatio, 1 / 6);
    assert.deepEqual(scan.top, [
      { value: "a", count: 3 },
      { value: "b", count: 2 },
    ]);

    const note = await columnScanFixture(path, "note");
    assert.deepEqual(note.scan?.top, [
      { value: "x", count: 3 },
      { value: "y", count: 3 },
    ]);
    assert.equal(note.scan?.distinct, 2);

    const shares = await emptySharesFixture(path, ["label"]);
    assert.deepEqual(shares.shares, [
      {
        name: "label",
        scanned: 6,
        rowCount: 6,
        complete: true,
        nulls: 1,
        empties: 0,
        emptyRatio: 1 / 6,
      },
    ]);
  });
});

test("ui host: a scanned column that does not exist answers with an error", async () => {
  await withFixture(mixedShape(), async (path) => {
    const scan = await columnScanFixture(path, "missing-column");
    assert.equal(scan.scan, null);
    assert.match(String(scan.error), /no column named missing-column/);
    const shares = await emptySharesFixture(path, ["missing-column"]);
    assert.equal(shares.shares, null);
    assert.match(String(shares.error), /no columns to scan/);
  });
});

test("ui host: search reports matching rows, their first column and the file total", async () => {
  await withFixture(mixedShape(), async (path) => {
    const label = await searchFixture(path, "a");
    assert.deepEqual(label.rows, [0, 2, 3]);
    assert.deepEqual(label.columns, [1, 1, 1]);
    assert.equal(label.rowCount, 6);
    assert.equal(label.scanned, 6);
    assert.equal(label.capped, false);
    assert.equal(label.cancelled, false);

    const note = await searchFixture(path, "x");
    assert.deepEqual(note.rows, [0, 2, 4]);
    assert.deepEqual(note.columns, [2, 2, 2]);

    const scoped = await searchFixture(path, "a", [0]);
    assert.deepEqual(scoped.rows, []);
    assert.deepEqual(scoped.columns, []);
    assert.equal(scoped.rowCount, 6, "a scoped search still reports the whole file's row count");
    assert.equal(scoped.scanned, 6);
    assert.equal(scoped.capped, false);
  });
});

test("ui host: search caps kept rows and still reports the full scan", async () => {
  const rows = 5_100;
  const bytes = new Uint8Array(
    parquetWriteBuffer({
      columnData: [
        {
          name: "id",
          data: Int32Array.from({ length: rows }, (_, index) => index + 1),
          type: "INT32",
        },
        { name: "label", data: Array.from({ length: rows }, () => "needle"), type: "STRING" },
      ],
    }),
  );
  await withFixture(bytes, async (path) => {
    const result = await searchFixture(path, "needle");
    assert.equal(result.rows?.length, 5_000, "kept hits stop at the protocol cap");
    assert.equal(result.rows?.[0], 0);
    assert.equal(result.rows?.at(-1), 4_999);
    assert.equal(result.columns.length, 5_000);
    assert.ok(result.columns.every((column) => column === 1));
    assert.equal(result.rowCount, rows);
    assert.equal(result.scanned, rows);
    assert.equal(result.capped, true);

    const scoped = await searchFixture(path, "needle", [0]);
    assert.deepEqual(scoped.rows, []);
    assert.equal(scoped.capped, false);
    assert.equal(scoped.scanned, rows);
  });
});

test("ui host: filter answers carry the host's complete payload shape", async () => {
  await withFixture(mixedShape(), async (path) => {
    const result = await filterFixture(path, [{ column: "label", query: "a", operator: "equals" }]);
    assert.deepEqual(result.rows, [0, 2, 3]);
    assert.equal(result.rowCount, 6);
    assert.equal(result.scanned, 6);
    assert.equal(result.capped, false);
    assert.equal(result.cancelled, false);
  });
});

test("ui host: a broken fixture fails with the full protocol error shape", async () => {
  const bytes = new TextEncoder().encode("not a parquet file");
  await withFixture(bytes, async (path) => {
    const profile = await profileFixture(path);
    assert.equal(profile.profile, null);
    assert.match(String(profile.error), /footer != PAR1/);

    const search = await searchFixture(path, "anything");
    assert.deepEqual(
      { ...search, error: undefined },
      {
        rows: null,
        columns: [],
        rowCount: 0,
        capped: false,
        cancelled: false,
        scanned: 0,
        error: undefined,
      },
    );
    assert.match(String(search.error), /footer != PAR1/);
  });
});
