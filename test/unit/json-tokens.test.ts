import { test } from "node:test";
import assert from "node:assert/strict";
import { tokenizeJson } from "../../src/react/util/jsonTokens";

test("tokenizeJson: bare NaN, Infinity, -Infinity and -0 are number tokens", () => {
  const text = '{"a":NaN,"b":Infinity,"c":-Infinity,"d":-0,"e":1e400}';
  const tokens = tokenizeJson(text, { preserveWhitespace: true });
  assert.deepEqual(
    tokens.filter((token) => token.type === "number").map((token) => token.text),
    ["NaN", "Infinity", "-Infinity", "-0", "1e400"],
  );
  assert.equal(tokens.map((token) => token.text).join(""), text);
});
