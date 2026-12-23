import assert from "node:assert/strict";
import test from "node:test";
import { sameFileFingerprint } from "@/common/fileFingerprint";

test("file fingerprint: same size and mtime with a different ctime is not the same snapshot", () => {
  const left = { size: 100, mtimeMs: 42, ctimeMs: 7 };
  assert.equal(sameFileFingerprint(left, { ...left }), true);
  assert.equal(sameFileFingerprint(left, { ...left, ctimeMs: 8 }), false);
  assert.equal(
    sameFileFingerprint(left, { size: 100, mtimeMs: 42 }),
    false,
    "an old cache entry without ctime cannot prove it is the same bytes",
  );
});
