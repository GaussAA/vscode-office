import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyEntry } from "../../src/service/entryClassifier";
import { classifyHit } from "../../src/service/jsonlDocument";
import type { JsonlEntryDetail } from "../../src/common/jsonlTypes";
import {
  buildEntryModel,
  fullValueText,
  jsonText,
  makePathKey,
} from "../../src/react/view/entry/entryFormat";
import { readPanel, readSelection } from "../../src/react/view/entry/entrySelection";
import { collectMatchPaths, firstMatchKey } from "../../src/react/view/json/jsonPreviewFormat";
import { jsonPrettyText, jsonPreviewText } from "../../src/react/view/parquet/parquetPreview";
import { isRawJsonNumber, rawJsonNumberText } from "../../src/common/losslessJson";

const source =
  '{"id":9007199254740993,"huge":1e400,"negzero":-0,"frac":1.2300,"nested":[9223372036854775807]}';
const pretty = [
  "{",
  '  "id": 9007199254740993,',
  '  "huge": 1e400,',
  '  "negzero": -0,',
  '  "frac": 1.2300,',
  '  "nested": [',
  "    9223372036854775807",
  "  ]",
  "}",
].join("\n");

function parsed() {
  const entry = classifyEntry(source);
  assert.equal(entry.kind, "value");
  assert.ok(entry.value !== undefined);
  return entry;
}

function detailOf(entry: ReturnType<typeof classifyEntry>): JsonlEntryDetail {
  if (entry.kind !== "value" || entry.value === undefined)
    throw new Error("expected a value entry");
  return {
    kind: "value",
    index: 0,
    size: entry.byteSize,
    raw: entry.text.slice(0, 120),
    label: entry.label,
    value: entry.value,
    text: "",
    textChars: source.length,
    textTruncated: false,
  };
}

test("lossless consumers: classifyEntry keeps raw number lexemes and the identity label", () => {
  const entry = parsed();
  assert.equal(entry.label, "9007199254740993");
  const value = entry.value as Record<string, unknown>;
  assert.ok(isRawJsonNumber(value.id));
  assert.equal(rawJsonNumberText(value.id), "9007199254740993");
  assert.ok(isRawJsonNumber(value.huge));
  assert.ok(isRawJsonNumber(value.negzero));
  assert.ok(isRawJsonNumber(value.frac));
});

test("lossless consumers: tree preview, kind and type label treat a raw number as a number", () => {
  const entry = parsed();
  const model = buildEntryModel(entry.value);
  const id = model.nodes.find((node) => node.path.join(".") === "id");
  assert.ok(id);
  assert.equal(id.preview, "9007199254740993");
  assert.equal(id.kind, "number");
  assert.equal(id.typeLabel, "number");
  assert.equal(id.composite, false);
  assert.equal(id.children.length, 0);
  const huge = model.nodes.find((node) => node.path.join(".") === "huge");
  assert.equal(huge?.preview, "1e400");
  const negzero = model.nodes.find((node) => node.path.join(".") === "negzero");
  assert.equal(negzero?.preview, "-0");
  const nested = model.nodes.find((node) => node.path.join(".") === "nested");
  assert.equal(nested?.children[0]?.preview, "9223372036854775807");
});

test("lossless consumers: Copy value and the value panel reproduce the exact numeric tokens", () => {
  const entry = parsed();
  assert.equal(jsonText(entry.value), pretty);
  assert.deepEqual(fullValueText(entry.value, 10_000), {
    text: pretty,
    chars: pretty.length,
    truncated: false,
  });
  const selection = readSelection(detailOf(entry), makePathKey(["id"]), 0);
  assert.ok(selection);
  assert.equal(selection.preview, "9007199254740993");
  assert.equal(selection.typeLabel, "number");
  assert.equal(readPanel(selection).text, "9007199254740993");
});

test("lossless consumers: root-level scalar copy keeps the exact source token", () => {
  const entry = classifyEntry("9007199254740993");
  assert.equal(entry.kind, "value");
  assert.equal(jsonText(entry.value), "9007199254740993");
  assert.equal(fullValueText(entry.value, 100).text, "9007199254740993");
});

test("lossless consumers: search hit classification sees a raw number as a leaf value", () => {
  const entry = parsed();
  assert.equal(classifyHit(entry.value, "9007199254740993"), "value");
  assert.equal(classifyHit(entry.value, "id"), "key");
  assert.equal(classifyHit(entry.value, "rawNumber"), undefined);
});

test("lossless consumers: object-root search finds and snippets raw numbers exactly", () => {
  const entry = parsed();
  assert.equal(firstMatchKey(entry.value, "9007199254740993"), makePathKey(["id"]));
  const matches = collectMatchPaths(entry.value, "1e400");
  assert.equal(matches.length, 1);
  assert.equal(matches[0].path, "huge");
  assert.equal(matches[0].snippet, "1e400");
  assert.equal(
    collectMatchPaths(entry.value, "rawNumber").length,
    0,
    "the lossless wrapper key must never leak into search",
  );
});

test("lossless consumers: Parquet JSON-string containers display exact numeric tokens", () => {
  assert.equal(
    jsonPreviewText(source),
    '{"id":9007199254740993,"huge":1e400,"negzero":-0,"frac":1.2300,"nested":[9223372036854775807]}',
  );
  assert.equal(jsonPrettyText(source), pretty);
});
