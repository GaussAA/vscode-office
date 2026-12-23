import assert from "node:assert/strict";
import test from "node:test";
import { parquetWriteBuffer } from "hyparquet-writer";
import { formatCellValue } from "@/common/parquetCellFormat";
import { openParquetFile, readParquetRows } from "@/common/parquetReader";
import { memoryByteSource } from "@/service/jsonlFile";
import { cellSearchText } from "@/service/parquetColumnScan";
import { filterParquetValues } from "@/service/parquetFilter";
import {
  profileFromParquet,
  readParquetProfile,
  scanEmptyShares,
  scanParquetColumn,
} from "@/service/parquetProfile";
import { searchParquetValues } from "@/service/parquetSearch";

/**
 * A plain BYTE_ARRAY has no text annotation. Its bytes are data, not a UTF-8 fallback:
 * the table reads them as raw bytes and every host scan must use the same projection.
 */
function byteFixtureBuffer() {
  return parquetWriteBuffer({
    columnData: [
      { name: "id", data: Int32Array.from([1, 2, 3, 4]), type: "INT32" },
      {
        name: "raw",
        data: [
          Uint8Array.from([0xff, 0xfe, 0x80]),
          Uint8Array.from([0xef, 0xbf, 0xbd]),
          Uint8Array.from([0x61, 0x62, 0x63]),
          new Uint8Array(),
        ],
        type: "BYTE_ARRAY",
      },
      {
        name: "text",
        data: ["café", "β", "gamma", "delta"],
        type: "STRING",
      },
    ],
  });
}

function mapFixtureBuffer() {
  return parquetWriteBuffer({
    schema: [
      { name: "root", num_children: 2 },
      {
        name: "attrs",
        repetition_type: "OPTIONAL",
        converted_type: "MAP",
        logical_type: { type: "MAP" },
        num_children: 1,
      },
      { name: "key_value", repetition_type: "REPEATED", num_children: 2 },
      {
        name: "key",
        type: "BYTE_ARRAY",
        converted_type: "UTF8",
        repetition_type: "REQUIRED",
      },
      {
        name: "value",
        type: "BYTE_ARRAY",
        converted_type: "UTF8",
        repetition_type: "OPTIONAL",
      },
      {
        name: "label",
        type: "BYTE_ARRAY",
        converted_type: "UTF8",
        repetition_type: "OPTIONAL",
      },
    ],
    columnData: [
      {
        name: "attrs",
        data: [
          new Map<string, string>([
            ["__proto__", "kept"],
            ["safe", "yes"],
          ]),
          new Map<string, string>([
            ["normal", "__proto__"],
            ["another", "value"],
          ]),
        ],
      },
      { name: "label", data: ["__proto__", "plain"] },
    ],
  });
}

test("BYTE_ARRAY: rows keep raw bytes, and the table projection is the host search key", async () => {
  const info = await openParquetFile(byteFixtureBuffer());
  const rows = await readParquetRows(info.file, info.metadata, 0, 4, { utf8: false });
  const raw = info.columns.find((column) => column.name === "raw");
  const text = info.columns.find((column) => column.name === "text");
  assert.ok(raw && text);

  assert.deepEqual(rows[0]?.raw, Uint8Array.from([0xff, 0xfe, 0x80]));
  assert.equal(formatCellValue(rows[0]?.raw, raw.type), "0xff fe 80");
  assert.equal(cellSearchText(rows[0]?.raw, raw.type), "0xff fe 80");
  assert.equal(cellSearchText(rows[0]?.["raw"], "BYTE_ARRAY"), "0xff fe 80");

  // A declared string still decodes to text (including non-ASCII), not hex.
  assert.equal(rows[0]?.text, "café");
  assert.equal(formatCellValue(rows[0]?.text, text.type), "café");
  assert.equal(cellSearchText(rows[0]?.text, text.type), "café");
});

test("BYTE_ARRAY: readParquetRows defaults to raw bytes for unannotated binary", async () => {
  const info = await openParquetFile(byteFixtureBuffer());
  const rows = await readParquetRows(info.file, info.metadata, 0, 1);
  assert.deepEqual(rows[0]?.raw, Uint8Array.from([0xff, 0xfe, 0x80]));
  assert.equal(rows[0]?.text, "café");
});

test("BYTE_ARRAY: whole-file search matches the table hex, not replacement-character hex", async () => {
  const info = await openParquetFile(byteFixtureBuffer());

  assert.deepEqual((await searchParquetValues(info, "ff fe 80")).rows, [0]);
  assert.deepEqual((await searchParquetValues(info, "0xff fe 80")).rows, [0]);
  assert.deepEqual((await searchParquetValues(info, "61 62 63")).rows, [2]);
  assert.deepEqual(
    (await searchParquetValues(info, "ef bf bd")).rows,
    [1],
    "only the actual EF BF BD bytes match, not a lossy decode of FF FE 80",
  );
  assert.deepEqual(
    (await searchParquetValues(info, "\uFFFD")).rows,
    [],
    "invalid bytes must never be searched through a replacement character",
  );
  assert.deepEqual(
    (await searchParquetValues(info, "abc")).rows,
    [],
    "plain BYTE_ARRAY bytes display as hex, never as decoded text",
  );

  // Declared text remains searchable as text.
  assert.deepEqual((await searchParquetValues(info, "café")).rows, [0]);
});

test("BYTE_ARRAY: whole-file filter uses the same table hex projection", async () => {
  const info = await openParquetFile(byteFixtureBuffer());

  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "raw", query: "ff fe 80", operator: "contains" }]))
      .rows,
    [0],
  );
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "raw", query: "0xff fe 80", operator: "equals" }]))
      .rows,
    [0],
  );
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "raw", query: "ef bf bd", operator: "contains" }]))
      .rows,
    [1],
  );
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "raw", query: "\uFFFD", operator: "contains" }]))
      .rows,
    [],
  );
});

test("BYTE_ARRAY: the profile histogram and statistics use the table display text", async () => {
  const bytes = byteFixtureBuffer();
  const info = await openParquetFile(bytes);
  const scan = await scanParquetColumn(memoryByteSource(new Uint8Array(bytes)), "raw");

  assert.equal(scan.empties, 1, "empty raw bytes are still empty, without a lossy string");
  assert.equal(scan.nulls, 0);
  assert.deepEqual(
    scan.top.map((entry) => entry.value).sort(),
    ["0x61 62 63", "0xef bf bd", "0xff fe 80"].sort(),
  );
  assert.ok(scan.top.every((entry) => !entry.value.includes("\uFFFD")));

  const profile = await readParquetProfile(memoryByteSource(new Uint8Array(bytes)));
  const raw = profile.columns.find((column) => column.name === "raw");
  assert.ok(raw);
  assert.equal(info.columns.find((column) => column.name === "raw")?.type, "BYTE_ARRAY");

  // The writer skips byte-array statistics, so inject raw footer min/max on a cloned metadata.
  const metadata = structuredClone(info.metadata);
  let injected = 0;
  for (const group of metadata.row_groups ?? []) {
    for (const chunk of group.columns) {
      if (chunk.meta_data?.path_in_schema?.[0] !== "raw") continue;
      chunk.meta_data.statistics = {
        min_value: Uint8Array.from([0x61, 0x62, 0x63]),
        max_value: Uint8Array.from([0xff, 0xfe, 0x80]),
      };
      injected += 1;
    }
  }
  assert.ok(injected > 0);
  const withStats = profileFromParquet({ metadata, columns: info.columns });
  const rawStats = withStats.columns.find((column) => column.name === "raw");
  assert.equal(rawStats?.min, "0x61 62 63");
  assert.equal(rawStats?.max, "0xff fe 80");

  const textScan = await scanParquetColumn(memoryByteSource(new Uint8Array(bytes)), "text");
  assert.ok(textScan.top.some((entry) => entry.value === "café"));
});

test("BYTE_ARRAY: empty-share scan reads raw bytes the same way", async () => {
  const shares = await scanEmptyShares(memoryByteSource(new Uint8Array(byteFixtureBuffer())), [
    "raw",
  ]);
  assert.equal(shares[0]?.nulls, 0);
  assert.equal(shares[0]?.empties, 1);
});

test("MAP: a __proto__ map key survives table rows, search, filter and profile scans", async () => {
  const info = await openParquetFile(mapFixtureBuffer());
  const rows = await readParquetRows(info.file, info.metadata, 0, 2, { utf8: false });
  const first = rows[0]?.attrs as Record<string, unknown>;
  assert.ok(first);
  assert.equal(Object.hasOwn(first, "__proto__"), true);
  assert.equal(first["__proto__"], "kept");
  assert.equal(first["safe"], "yes");
  assert.equal(Object.getPrototypeOf(first), Object.prototype);
  const model = formatCellValue(first);
  assert.ok(model.includes('"__proto__":"kept"'), model);
  assert.ok(model.includes('"safe":"yes"'), model);
  // Ordinary text (including a literal "__proto__" value) and normal map keys stay strings.
  assert.equal(rows[0]?.label, "__proto__");
  assert.equal(typeof rows[0]?.label, "string");
  const second = rows[1]?.attrs as Record<string, unknown>;
  assert.equal(second["normal"], "__proto__");
  assert.equal(typeof second["normal"], "string");
  assert.equal(second["another"], "value");
  assert.equal(rows[1]?.label, "plain");

  assert.deepEqual((await searchParquetValues(info, "kept")).rows, [0]);
  assert.deepEqual(
    (await filterParquetValues(info, [{ column: "attrs", query: "kept", operator: "contains" }]))
      .rows,
    [0],
  );
  const profile = await scanParquetColumn(
    memoryByteSource(new Uint8Array(mapFixtureBuffer())),
    "attrs",
  );
  assert.ok(
    profile.top.some((entry) => entry.value.includes('"__proto__":"kept"')),
    JSON.stringify(profile.top),
  );
});

test("JSON annotation: row reads and flat searches keep raw numeric tokens", async () => {
  const source =
    '{"id":9007199254740993,"huge":1e400,"negzero":-0,"frac":1.2300,"nested":[9223372036854775807]}';
  const buffer = parquetWriteBuffer({
    columnData: [
      {
        name: "doc",
        data: [new TextEncoder().encode(source)],
        type: "BYTE_ARRAY",
      },
    ],
  });
  const info = await openParquetFile(buffer);
  const metadata = structuredClone(info.metadata);
  const leaf = metadata.schema.find((element) => element.name === "doc");
  assert.ok(leaf);
  leaf.converted_type = "JSON";
  leaf.logical_type = { type: "JSON" };

  const rows = await readParquetRows(info.file, metadata, 0, 1, { utf8: false });
  assert.equal(
    formatCellValue(rows[0]?.doc, "JSON"),
    '{"id":9007199254740993,"huge":1e400,"negzero":-0,"frac":1.2300,"nested":[9223372036854775807]}',
  );
  const annotated = { ...info, metadata };
  assert.deepEqual((await searchParquetValues(annotated, "9007199254740993")).rows, [0]);
  assert.deepEqual((await searchParquetValues(annotated, "9007199254740992")).rows, []);
  assert.deepEqual((await searchParquetValues(annotated, "1e400")).rows, [0]);
});
