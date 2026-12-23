import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { ParquetColumnProfile, ParquetProfile } from "@/common/parquetProfileTypes";
import { createParquetHandlers } from "@/provider/parquetHandlers";
import { openParquetFile } from "@/common/parquetReader";
import type { ByteSource } from "@/common/byteSource";
import { formatShare } from "@/react/view/parquet/formatShare";
import { memoryByteSource } from "@/service/jsonlFile";
import { ParquetScanCache, type ParquetScanFingerprint } from "@/service/parquetScanCache";
import {
  profileFromParquet,
  readParquetProfile,
  scanEmptyShares,
  scanParquetColumn,
} from "@/service/parquetProfile";

const fixture = (name: string) => new URL(`../fixtures/parquet/${name}.parquet`, import.meta.url);

async function bytesOf(name: string): Promise<Uint8Array> {
  return new Uint8Array(await readFile(fixture(name)));
}

function columnOf(profile: ParquetProfile, name: string): ParquetColumnProfile {
  const found = profile.columns.find((column) => column.name === name);
  assert.ok(found, `the profile has no column named ${name}`);
  return found;
}

/** A byte source that records how much of the file a read actually asks for. */
function countingSource(bytes: Uint8Array) {
  const reads: Array<{ offset: number; length: number }> = [];
  const source: ByteSource = {
    size: bytes.byteLength,
    async read(offset, length) {
      const slice = bytes.subarray(offset, offset + length);
      reads.push({ offset, length: slice.byteLength });
      return slice;
    },
  };
  return {
    source,
    reads,
    get bytesRead(): number {
      return reads.reduce((total, read) => total + read.length, 0);
    },
  };
}

// --------------------------------------------------------------- the answer

test("profile: every column of a multi-row-group file is answered from statistics", async () => {
  const profile = await readParquetProfile(memoryByteSource(await bytesOf("multigroup")));

  assert.equal(profile.rowCount, 3000);
  assert.equal(profile.rowGroupCount, 3);
  assert.equal(profile.hasAnyStatistics, true);
  assert.deepEqual(
    profile.columns.map((column) => [column.name, column.state]),
    [
      ["id", "available"],
      ["name", "available"],
      ["score", "available"],
    ],
  );

  const id = columnOf(profile, "id");
  assert.equal(id.nullCount, 0);
  assert.equal(id.nullRatio, 0);
  assert.equal(id.min, "1");
  assert.equal(id.max, "3000");

  // 429 of 3000 rows have no name; the ratio is derived, not copied from the writer.
  const name = columnOf(profile, "name");
  assert.equal(name.nullCount, 429);
  assert.equal(name.nullRatio, 429 / 3000);
  assert.equal(name.min, "user-0");
  assert.equal(name.max, "user-99");

  const score = columnOf(profile, "score");
  // Writers normalize a zero minimum to negative zero per the Parquet specification.
  assert.equal(score.min, "-0");
  assert.equal(score.max, "99.9");
});

test("profile: a file written without statistics says so instead of reporting zeros", async () => {
  const profile = await readParquetProfile(memoryByteSource(await bytesOf("nostats")));

  assert.equal(profile.rowCount, 2000);
  assert.equal(profile.rowGroupCount, 2);
  assert.equal(profile.hasAnyStatistics, false);
  for (const column of profile.columns) {
    assert.equal(column.state, "missing", `${column.name} claimed ${column.state}`);
    assert.equal(column.groupsWithStatistics, 0);
    assert.equal(column.nullCount, undefined);
    assert.equal(column.nullRatio, undefined);
    assert.equal(column.min, undefined);
  }
});

test("profile: a nested column is not profiled, because leaf statistics are not row values", async () => {
  const profile = await readParquetProfile(memoryByteSource(await bytesOf("nested")));

  assert.equal(columnOf(profile, "tags").state, "nested");
  assert.equal(columnOf(profile, "meta").state, "nested");
  assert.equal(columnOf(profile, "id").state, "available");
  // A nested column is still accounted for; it just has no range and no ratio.
  assert.equal(columnOf(profile, "tags").groupsWithStatistics, 0);
});

test("profile: one row group without statistics is partial, not a silent total", async () => {
  const info = await openParquetFile((await bytesOf("multigroup")).buffer.slice(0) as ArrayBuffer);
  const metadata = structuredClone(info.metadata);
  // Simulate a writer that skipped statistics for one chunk: the answer covers two groups.
  const chunk = metadata.row_groups[1]?.columns[0]?.meta_data;
  assert.ok(chunk, "the fixture must have a chunk in its second row group");
  delete chunk.statistics;

  const profile = profileFromParquet({ metadata, columns: info.columns });
  const id = columnOf(profile, "id");

  assert.equal(id.state, "partial");
  assert.equal(id.groupsWithStatistics, 2);
  assert.equal(id.nullCount, 0, "the two groups that answered still add up");
  assert.equal(id.nullRatio, undefined, "a ratio against the whole file would be a lie");
});

// ------------------------------------------------------------ the byte count

test("profile: reading a profile asks for the footer, not for the file", async () => {
  const bytes = await bytesOf("multigroup");
  const counting = countingSource(bytes);
  await readParquetProfile(counting.source);

  // hyparquet probes the 8-byte tail first, then fetches exactly the metadata range.
  assert.equal(counting.reads.length, 2, "expected a probe and a metadata read");
  assert.ok(
    counting.bytesRead < bytes.byteLength / 4,
    `read ${counting.bytesRead} of ${bytes.byteLength} bytes — that is a data page, not a footer`,
  );
});

// ---------------------------------------------------------------- the glue

function harness(
  source: () => Promise<ByteSource>,
  options: {
    fingerprint?: () => Promise<ParquetScanFingerprint | null>;
    cache?: ParquetScanCache;
  } = {},
) {
  const emitted: Array<{ type: string; payload: any }> = [];
  const handlers = createParquetHandlers({
    openSource: source,
    emit: (type, payload) => emitted.push({ type, payload }),
    ...options,
  });
  return { handlers, emitted };
}

test("handlers: a profile request is answered with its requestId and a close", async () => {
  const bytes = await bytesOf("multigroup");
  let closed = false;
  const source = memoryByteSource(bytes);
  const { handlers, emitted } = harness(async () => ({
    ...source,
    close: () => {
      closed = true;
    },
  }));

  await handlers.profile({ requestId: 7 });

  assert.equal(emitted.length, 1);
  const message = emitted[0];
  assert.ok(message, "expected exactly one reply");
  assert.equal(message.type, "parquetProfileData");
  assert.equal(message.payload.requestId, 7);
  assert.equal(message.payload.profile.rowCount, 3000);
  assert.equal(message.payload.error, undefined);
  assert.equal(closed, true, "a per-request source must not leak its handle");
});

test("handlers: a request without a requestId is ignored, not half-answered", async () => {
  const { handlers, emitted } = harness(async () => memoryByteSource(new Uint8Array(0)));
  await handlers.profile({});
  await handlers.profile(undefined);
  assert.deepEqual(emitted, []);
});

test("handlers: a source that fails still answers, so the caller stops waiting", async () => {
  const { handlers, emitted } = harness(async () => {
    throw new Error("file moved");
  });

  await handlers.profile({ requestId: 3 });

  assert.equal(emitted.length, 1);
  const message = emitted[0];
  assert.ok(message, "expected exactly one reply");
  assert.equal(message.payload.requestId, 3);
  assert.equal(message.payload.profile, null);
  assert.match(message.payload.error, /file moved/);
});

test("handlers: a file that is not parquet reports the footer error instead of throwing", async () => {
  const text = new TextEncoder().encode("This is not a valid parquet file\n");
  const { handlers, emitted } = harness(async () => memoryByteSource(text));

  await handlers.profile({ requestId: 9 });

  assert.equal(emitted.length, 1);
  const message = emitted[0];
  assert.ok(message, "expected exactly one reply");
  assert.equal(message.payload.profile, null);
  assert.match(message.payload.error, /footer != PAR1/);
});

// ------------------------------------------------------------------ the scan

test("scan: top-N counts values and skips nulls the profile already reports", async () => {
  const scan = await scanParquetColumn(memoryByteSource(await bytesOf("multigroup")), "name");

  assert.equal(scan.name, "name");
  assert.equal(scan.rowCount, 3000);
  assert.equal(scan.scanned, 3000);
  assert.equal(scan.complete, true);
  assert.equal(scan.nulls, 429, "the 429 null names belong to the profile, not to top-N");
  assert.ok(scan.distinct > 0 && scan.distinct <= 100, `distinct is ${scan.distinct}`);
  assert.equal(scan.top.length, 10);
  assert.ok(
    scan.top.every((entry) => entry.value.startsWith("user-")),
    `a null value leaked into top-N: ${JSON.stringify(scan.top[0])}`,
  );
  // Every non-null name is a `user-N`, so the counts must add up to the non-null rows.
  const topSum = scan.top.reduce((total, entry) => total + entry.count, 0);
  assert.ok(topSum <= 3000 - 429, `counts exceed rows: ${topSum}`);
});

test("scan: empty lists are no data, and the empty share combines nulls and empties", async () => {
  const scan = await scanParquetColumn(memoryByteSource(await bytesOf("nested")), "tags");

  assert.equal(scan.rowCount, 6);
  assert.equal(scan.scanned, 6);
  assert.equal(scan.complete, true);
  // Rows 2 and 6 have no list at all; rows 3 and 5 carry an empty list. Both are "no data",
  // but they are different facts and the panel has to be able to say which is which.
  assert.equal(scan.nulls, 2);
  assert.equal(scan.empties, 2);
  assert.equal(scan.emptyRatio, 4 / 6);
  assert.equal(scan.distinct, 2);
  assert.deepEqual(scan.top.map((entry) => entry.value).sort(), ['["ja"]', '["ko","en"]']);
  assert.ok(
    scan.top.every((entry) => entry.value !== "[]"),
    `an empty list leaked into top-N: ${JSON.stringify(scan.top)}`,
  );
});

test("scan: an empty string is empty, not a top-N value", async () => {
  const scan = await scanParquetColumn(memoryByteSource(await bytesOf("nested")), "id");

  assert.equal(scan.nulls, 0);
  assert.equal(scan.empties, 1);
  assert.equal(scan.emptyRatio, 1 / 6);
  assert.equal(scan.distinct, 5);
  assert.ok(
    scan.top.every((entry) => entry.value !== ""),
    `an empty string leaked into top-N: ${JSON.stringify(scan.top)}`,
  );
});

test("scan: a row cap is reported as a prefix, not as the file", async () => {
  const scan = await scanParquetColumn(memoryByteSource(await bytesOf("multigroup")), "name", {
    maxRows: 100,
  });

  assert.equal(scan.scanned, 100);
  assert.equal(scan.complete, false);
  assert.equal(scan.rowCount, 3000);
});

test("scan: an unknown column is an error, not an empty histogram", async () => {
  await assert.rejects(
    scanParquetColumn(memoryByteSource(await bytesOf("multigroup")), "nope"),
    /no column named nope/,
  );
});

test("formatShare: <1% stays visible and a scanned prefix is marked with ~", () => {
  assert.deepEqual(formatShare("null", 0), {
    badge: "null 0%",
    percent: "0",
    marked: "0%",
  });
  assert.deepEqual(formatShare("null", 0.004), {
    badge: "null <1%",
    percent: "<1",
    marked: "<1%",
  });
  assert.deepEqual(formatShare("empty", 4 / 6), {
    badge: "empty 67%",
    percent: "67",
    marked: "67%",
  });
  assert.deepEqual(formatShare("empty", 1 / 3, true), {
    badge: "empty ~33%",
    percent: "33",
    marked: "~33%",
  });
});

test("scanEmptyShares: one pass answers every structured column without a histogram", async () => {
  const shares = await scanEmptyShares(memoryByteSource(await bytesOf("nested")), ["tags", "meta"]);

  const tags = shares.find((share) => share.name === "tags");
  assert.ok(tags, "tags is missing from the batch answer");
  assert.equal(tags.scanned, 6);
  assert.equal(tags.complete, true);
  assert.equal(tags.nulls, 2);
  assert.equal(tags.empties, 2);
  assert.equal(tags.emptyRatio, 4 / 6);

  const meta = shares.find((share) => share.name === "meta");
  assert.ok(meta, "meta is missing from the batch answer");
  assert.equal(meta.nulls, 2);
  assert.equal(meta.empties, 0);
  assert.equal(meta.emptyRatio, 2 / 6);
});

test("scanEmptyShares: a prefix is labelled and progress never reports a later row first", async () => {
  const progress: Array<[number, number]> = [];
  const shares = await scanEmptyShares(memoryByteSource(await bytesOf("nested")), ["tags"], {
    maxRows: 3,
    onProgress: (scanned, total) => progress.push([scanned, total]),
  });

  assert.equal(shares[0].scanned, 3);
  assert.equal(shares[0].complete, false);
  // Rows 1–3: one populated list, one missing list and one empty list.
  assert.equal(shares[0].nulls, 1);
  assert.equal(shares[0].empties, 1);
  assert.equal(shares[0].emptyRatio, 2 / 3);
  assert.ok(progress.length > 0, "the rail never received a progress number");
  assert.deepEqual(progress[progress.length - 1], [3, 3]);
});

test("scanEmptyShares: an aborted batch stops before decoding, and no names is an error", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    scanEmptyShares(memoryByteSource(await bytesOf("nested")), ["tags"], {
      signal: controller.signal,
    }),
    /scan cancelled/,
  );
  await assert.rejects(
    scanEmptyShares(memoryByteSource(await bytesOf("nested")), ["nope"]),
    /no columns to scan/,
  );
});

test("handlers: a column scan is answered with its requestId and a close", async () => {
  const bytes = await bytesOf("multigroup");
  let closed = false;
  const source = memoryByteSource(bytes);
  const { handlers, emitted } = harness(async () => ({
    ...source,
    close: () => {
      closed = true;
    },
  }));

  await handlers.columnScan({ requestId: 11, name: "name" });

  assert.equal(emitted.length, 1);
  const message = emitted[0];
  assert.ok(message, "expected exactly one reply");
  assert.equal(message.type, "parquetColumnScanData");
  assert.equal(message.payload.requestId, 11);
  assert.equal(message.payload.scan.complete, true);
  assert.equal(closed, true);
});

test("handlers: a scan request without a name is ignored", async () => {
  const { handlers, emitted } = harness(async () => memoryByteSource(new Uint8Array(0)));
  await handlers.columnScan({ requestId: 1 });
  assert.deepEqual(emitted, []);
});

test("handlers: a failed scan still answers with the error attached", async () => {
  const { handlers, emitted } = harness(async () => memoryByteSource(await bytesOf("multigroup")));

  await handlers.columnScan({ requestId: 2, name: "nope" });

  assert.equal(emitted.length, 1);
  const message = emitted[0];
  assert.ok(message, "expected exactly one reply");
  assert.equal(message.payload.scan, null);
  assert.match(message.payload.error, /no column named nope/);
});

// ------------------------------------------------------- the session scan cache

const fingerprint = {
  key: "file:///multigroup.parquet",
  size: 1024,
  mtimeMs: 1,
} satisfies ParquetScanFingerprint;

test("handlers: a repeated column scan hits the host cache instead of decoding again", async () => {
  let opens = 0;
  const cache = new ParquetScanCache();
  const { handlers, emitted } = harness(
    async () => {
      opens += 1;
      return memoryByteSource(await bytesOf("multigroup"));
    },
    { cache, fingerprint: async () => fingerprint },
  );

  await handlers.columnScan({ requestId: 1, name: "name" });
  await handlers.columnScan({ requestId: 2, name: "name" });

  const replies = emitted.filter((message) => message.type === "parquetColumnScanData");
  assert.equal(opens, 1, "the second scan must not open the source");
  assert.equal(replies.length, 2);
  assert.deepEqual(replies[1]?.payload.scan, replies[0]?.payload.scan);
  assert.equal(cache.get(fingerprint, "name")?.nulls, 429);
});

test("handlers: cacheable:false and a missing fingerprint both bypass the cache", async () => {
  let opens = 0;
  const cache = new ParquetScanCache();
  const source = async () => {
    opens += 1;
    return memoryByteSource(await bytesOf("multigroup"));
  };
  const direct = harness(source, { cache, fingerprint: async () => fingerprint });
  await direct.handlers.columnScan({ requestId: 1, name: "name", cacheable: false });
  await direct.handlers.columnScan({ requestId: 2, name: "name", cacheable: false });
  assert.equal(opens, 2, "inline requests must not share the cache");
  assert.equal(cache.fileCount, 0);

  opens = 0;
  const noFingerprint = harness(source, { cache, fingerprint: async () => null });
  await noFingerprint.handlers.columnScan({ requestId: 1, name: "name" });
  await noFingerprint.handlers.columnScan({ requestId: 2, name: "name" });
  assert.equal(opens, 2, "an unstatable document must not be cached");
  assert.equal(cache.fileCount, 0);
});

test("handlers: the batch scan reuses a cached column and decodes only the misses", async () => {
  let opens = 0;
  const cache = new ParquetScanCache();
  const { handlers, emitted } = harness(
    async () => {
      opens += 1;
      return memoryByteSource(await bytesOf("multigroup"));
    },
    { cache, fingerprint: async () => fingerprint },
  );

  await handlers.columnScan({ requestId: 1, name: "name" });
  const beforeBatch = opens;
  await handlers.emptyShareScan({ requestId: 2, names: ["name", "id"] });

  const batch = emitted.filter((message) => message.type === "parquetEmptyShareScanData").at(-1);
  assert.equal(opens, beforeBatch + 1, "only the uncached column may decode");
  assert.deepEqual(
    batch?.payload.shares.map((share: { name: string }) => share.name),
    ["name", "id"],
  );
  const nameShare = batch?.payload.shares[0];
  assert.equal(nameShare.nulls, 429, "the name share came from the full scan cache");
  assert.equal(nameShare.scanned, 3000);
});

test("handlers: an all-cached batch does not open a source at all", async () => {
  let opens = 0;
  const cache = new ParquetScanCache();
  const { handlers, emitted } = harness(
    async () => {
      opens += 1;
      return memoryByteSource(await bytesOf("multigroup"));
    },
    { cache, fingerprint: async () => fingerprint },
  );

  await handlers.columnScan({ requestId: 1, name: "name" });
  const beforeBatch = opens;
  await handlers.emptyShareScan({ requestId: 2, names: ["name"] });

  const batch = emitted.filter((message) => message.type === "parquetEmptyShareScanData").at(-1);
  assert.equal(opens, beforeBatch);
  assert.equal(batch?.payload.shares.length, 1);
  assert.equal(batch?.payload.shares[0].name, "name");
});
