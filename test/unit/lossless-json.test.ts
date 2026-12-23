import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isRawJsonNumber,
  parseJsonLossless,
  rawJsonNumberText,
} from "../../src/common/losslessJson";

function text(value: unknown): string {
  assert.ok(isRawJsonNumber(value), `expected a raw number, got ${String(value)}`);
  return rawJsonNumberText(value);
}

test("lossless JSON: integers outside the safe range keep their source lexeme", () => {
  const value = parseJsonLossless(
    '{"id":9007199254740993,"max":9223372036854775807,"min":-9223372036854775808}',
  ) as Record<string, unknown>;
  assert.equal(text(value.id), "9007199254740993");
  assert.equal(text(value.max), "9223372036854775807");
  assert.equal(text(value.min), "-9223372036854775808");
  assert.notEqual(text(value.id), String(Number(text(value.id))));
});

test("lossless JSON: exponents, tiny values, -0 and trailing zeros keep their spelling", () => {
  const value = parseJsonLossless(
    '{"huge":1e400,"tiny":1e-400,"negzero":-0,"zero":0,"frac":1.2300,"exp":1E+02}',
  ) as Record<string, unknown>;
  assert.equal(text(value.huge), "1e400");
  assert.equal(text(value.tiny), "1e-400");
  assert.equal(text(value.negzero), "-0");
  assert.equal(text(value.zero), "0");
  assert.equal(text(value.frac), "1.2300");
  assert.equal(text(value.exp), "1E+02");
});

test("lossless JSON: nested arrays, objects, strings and literals are still real JSON values", () => {
  const value = parseJsonLossless(
    '{"list":[1,{"id":9007199254740993,"ok":true,"nil":null}],"s":"a\\n\\u4e2d\\ud83d\\ude00","b":false}',
  ) as Record<string, unknown>;
  assert.ok(Array.isArray(value.list));
  assert.equal(text((value.list as unknown[])[0]), "1");
  const first = (value.list as unknown[])[1] as Record<string, unknown>;
  assert.equal(text(first.id), "9007199254740993");
  assert.equal(first.ok, true);
  assert.equal(first.nil, null);
  assert.equal(value.s, "a\n中😀");
  assert.equal(value.b, false);
});

test("lossless JSON: duplicate keys keep the last value, including a raw number", () => {
  const value = parseJsonLossless('{"a":1,"a":9007199254740993}') as Record<string, unknown>;
  assert.equal(text(value.a), "9007199254740993");
  assert.deepEqual(Object.keys(value), ["a"]);
});

test("lossless JSON: an own __proto__ key is data, not prototype pollution", () => {
  const value = parseJsonLossless(
    '{"__proto__":{"polluted":true},"id":9007199254740993}',
  ) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(value), Object.prototype);
  assert.equal(Object.hasOwn(value, "__proto__"), true);
  assert.deepEqual(value.__proto__, { polluted: true });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  assert.equal(text(value.id), "9007199254740993");
});

test("lossless JSON: the raw-number envelope survives the host → webview JSON transport", () => {
  const value = parseJsonLossless('{"id":9007199254740993,"nested":[1.2300,1e400]}') as Record<
    string,
    unknown
  >;
  const transported = JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  assert.equal(text(transported.id), "9007199254740993");
  assert.equal(text((transported.nested as unknown[])[0]), "1.2300");
  assert.equal(text((transported.nested as unknown[])[1]), "1e400");
});

test("lossless JSON: malformed input throws the same JSON.parse error class and message", () => {
  for (const bad of ["{broken", '{"a":1,}', '{"n":01}', "[1,2,]", '"unterminated', ""]) {
    let expected: unknown;
    try {
      JSON.parse(bad);
    } catch (error) {
      expected = error;
    }
    assert.ok(expected instanceof SyntaxError);
    assert.throws(
      () => parseJsonLossless(bad),
      (error: unknown) => error instanceof SyntaxError && error.message === expected.message,
      `input ${JSON.stringify(bad)}: ${expected.message}`,
    );
  }
});

test("lossless JSON: whitespace around a top-level raw number is allowed, trailing junk is not", () => {
  assert.equal(text(parseJsonLossless(" \r\n\t-12.50e+3 \n")), "-12.50e+3");
  assert.throws(() => parseJsonLossless("1 2"), SyntaxError);
  assert.throws(() => parseJsonLossless("+1"), SyntaxError);
});

test("lossless JSON: handles deep arrays without falling over at the tree depth cap", () => {
  const depth = 300;
  const value = parseJsonLossless(`${"[".repeat(depth)}9007199254740993${"]".repeat(depth)}`);
  let current = value;
  for (let index = 0; index < depth; index++) {
    assert.ok(Array.isArray(current));
    current = (current as unknown[])[0];
  }
  assert.equal(text(current), "9007199254740993");
});
