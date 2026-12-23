import assert from "node:assert/strict";
import test from "node:test";
import { parseJsonLossless } from "@/common/losslessJson";
import { categorizeType } from "@/common/parquetSchema";
import { formatCellValue } from "@/common/parquetCellFormat";
import { jsonPreviewText } from "@/react/view/parquet/parquetPreview";

test("categorizeType: one decode for the icon and the alignment", () => {
  const cases = {
    BOOLEAN: "bool",
    INT32: "numeric",
    INT64: "numeric",
    DOUBLE: "numeric",
    FLOAT: "numeric",
    "DECIMAL(10,2)": "numeric",
    INTERVAL: "numeric",
    "TIMESTAMP(MILLIS,true)": "datetime",
    TIMESTAMP_MILLIS: "datetime",
    DATE: "datetime",
    TIME_MILLIS: "datetime",
    STRING: "string",
    BYTE_ARRAY: "string",
    UTF8: "string",
    "LIST<STRING>": "structure",
    STRUCT: "structure",
    MAP: "structure",
    JSON: "structure",
    UNKNOWN: "field",
  };
  for (const [type, expected] of Object.entries(cases)) {
    assert.equal(categorizeType(type), expected, type);
  }
});

test("categorizeType: a nested type is a structure, not whatever it contains", () => {
  // The old icon check looked for STRING before LIST, so a list of strings got the string icon.
  assert.equal(categorizeType("LIST<STRING>"), "structure");
  assert.equal(categorizeType("MAP<STRING,INT32>"), "structure");
});

test('formatCellValue: null and undefined render as empty, not "null"', () => {
  assert.equal(formatCellValue(null), "");
  assert.equal(formatCellValue(undefined), "");
});

test("formatCellValue: keeps precision for bigint and ISO for dates", () => {
  assert.equal(formatCellValue(9007199254740993n), "9007199254740993");
  assert.equal(formatCellValue(new Date("2026-11-05T00:00:00Z")), "2026-11-05T00:00:00.000Z");
});

test("formatCellValue: serialises objects and stringifies scalars", () => {
  assert.equal(formatCellValue({ a: 1 }), '{"a":1}');
  assert.equal(formatCellValue([1, 2]), "[1,2]");
  assert.equal(formatCellValue(true), "true");
  assert.equal(formatCellValue(3.5), "3.5");
});

test("formatCellValue: nested non-finite numbers and -0 keep a distinguishable literal", () => {
  assert.equal(formatCellValue(NaN), "NaN");
  assert.equal(formatCellValue(Infinity), "Infinity");
  assert.equal(formatCellValue(-Infinity), "-Infinity");
  assert.equal(formatCellValue(-0), "-0");
  assert.equal(formatCellValue([NaN, Infinity, -Infinity, -0]), "[NaN,Infinity,-Infinity,-0]");
  assert.equal(
    formatCellValue({ a: NaN, b: { c: Infinity, d: -Infinity }, z: -0 }),
    '{"a":NaN,"b":{"c":Infinity,"d":-Infinity},"z":-0}',
  );
});

test("formatCellValue: nested lossless raw numbers keep their exact numeric token", () => {
  const value = parseJsonLossless(
    '{"id":9007199254740993,"huge":1e400,"negzero":-0,"frac":1.2300,"nested":[9223372036854775807]}',
  );
  assert.equal(
    formatCellValue(value),
    '{"id":9007199254740993,"huge":1e400,"negzero":-0,"frac":1.2300,"nested":[9223372036854775807]}',
  );
  assert.equal(formatCellValue([parseJsonLossless("1e-400")]), "[1e-400]");
});

test("formatCellValue: nested bytes always use the table's hex projection", () => {
  assert.equal(formatCellValue({ blob: new Uint8Array([0xff, 0xfe]) }), '{"blob":"0xfffe"}');
  assert.equal(
    formatCellValue({ blob: new Uint8Array([0x61, 0x62, 0x63]) }),
    '{"blob":"0x616263"}',
    "raw bytes under a container are not decoded as UTF-8 text",
  );
});

test("formatCellValue: nested display agrees with the table container preview", () => {
  const values: unknown[] = [
    [NaN, Infinity, -Infinity, -0],
    { a: NaN, b: { c: Infinity, d: -Infinity }, z: -0 },
    { blob: new Uint8Array([0x61, 0x62, 0x63]) },
    parseJsonLossless('{"id":9007199254740993,"huge":1e400,"zero":-0}'),
  ];
  for (const value of values) {
    assert.equal(formatCellValue(value), jsonPreviewText(value));
  }
});
