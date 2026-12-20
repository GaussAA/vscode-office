import assert from "node:assert/strict";
import { test } from "node:test";
import {
  INSPECT_PREVIEW_LIMIT,
  parquetFullText,
  parquetScalarText,
  parquetSizeInfo,
} from "../../src/react/view/parquet/parquetInspection";
import { mediaOfValue } from "../../src/react/view/parquet/parquetMedia";

const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const topMedia = mediaOfValue(png);

test("inspection: scalar text and top-level media keep their display contract", () => {
  assert.equal(parquetScalarText(null, "STRING", null, "NULL"), "NULL");
  assert.equal(parquetScalarText("hello", "STRING", null, "NULL"), "hello");
  assert.equal(parquetScalarText(png, "BYTE_ARRAY", topMedia, "NULL"), "[image/png · 11 B]");
});

test("inspection: media-bearing containers use placeholders in the full copy text", () => {
  const value = { preview: png, note: "hello" };
  const text = parquetFullText(value, undefined, true, null, "NULL");
  assert.match(text, /\[image\/png · 11 B\]/);
  assert.match(text, /"note":"hello"/);
  assert.ok(!text.includes("0x89"), "full copy must not expand media bytes");
});

test("inspection: a container size is exact while its compact preview fits", () => {
  const compact = '{"a":"你好"}';
  const size = parquetSizeInfo('{\n  "a": "你好"\n}', compact, "");
  assert.equal(size.chars, compact.length);
  assert.equal(size.bytes, new TextEncoder().encode(compact).length);
  assert.equal(size.charsEstimated, false);
  assert.equal(size.bytesEstimated, false);
  assert.equal(size.truncated, false);
});

test("inspection: a cut compact container reports a lower bound, not a fake exact size", () => {
  const compact = `[${"1,".repeat(INSPECT_PREVIEW_LIMIT)}1]`;
  const size = parquetSizeInfo("[]", compact, "");
  assert.equal(size.chars, compact.length);
  assert.equal(size.bytes, compact.length);
  assert.equal(size.charsEstimated, true);
  assert.equal(size.bytesEstimated, true);
});

test("inspection: a huge scalar keeps exact chars but reports a byte lower bound", () => {
  const huge = "x".repeat(1_000_001);
  const size = parquetSizeInfo(huge, null, huge);
  assert.equal(size.chars, huge.length);
  assert.equal(size.bytes, huge.length);
  assert.equal(size.charsEstimated, false);
  assert.equal(size.bytesEstimated, true);
  assert.equal(size.truncated, true);
  assert.equal(size.shown.length, INSPECT_PREVIEW_LIMIT);
});
