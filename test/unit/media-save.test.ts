import assert from "node:assert/strict";
import { test } from "node:test";
import { Buffer } from "node:buffer";
import {
  MAX_MEDIA_SAVE_BYTES,
  MEDIA_SAVE_CHUNK_BYTES,
  mediaSaveChunkCount,
} from "../../src/common/mediaSaveTypes";
import { MediaSaveAssembler, sanitizeMediaFileName } from "../../src/service/mediaSave";

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

test("media save: suggested names cannot escape the dialog directory", () => {
  assert.equal(sanitizeMediaFileName("clip-row1.mp4"), "clip-row1.mp4");
  assert.equal(sanitizeMediaFileName("../a/b\\c:d.mp4"), "-a-b-c-d.mp4");
  assert.equal(sanitizeMediaFileName("..."), "media.bin");
  assert.equal(sanitizeMediaFileName("x".repeat(200)).length, 120);
});

test("media save: chunk count matches the protocol boundary", () => {
  assert.equal(mediaSaveChunkCount(1), 1);
  assert.equal(mediaSaveChunkCount(MEDIA_SAVE_CHUNK_BYTES), 1);
  assert.equal(mediaSaveChunkCount(MEDIA_SAVE_CHUNK_BYTES + 1), 2);
});

test("media save: ordered chunks reassemble into the original bytes", () => {
  const bytes = Buffer.alloc(MEDIA_SAVE_CHUNK_BYTES + 123, 0x5a);
  const assembler = new MediaSaveAssembler();
  assert.deepEqual(
    assembler.begin({
      requestId: 7,
      fileName: "clip.mp4",
      totalBytes: bytes.byteLength,
      chunkCount: 2,
    }),
    { ok: true },
  );
  assert.deepEqual(
    assembler.chunk({
      requestId: 7,
      index: 0,
      base64: base64(bytes.subarray(0, MEDIA_SAVE_CHUNK_BYTES)),
    }),
    { done: false },
  );
  const result = assembler.chunk({
    requestId: 7,
    index: 1,
    base64: base64(bytes.subarray(MEDIA_SAVE_CHUNK_BYTES)),
  });
  if ("error" in result) assert.fail(result.error);
  assert.equal(result.done, true);
  if (result.done) {
    assert.equal(result.save.requestId, 7);
    assert.equal(result.save.fileName, "clip.mp4");
    assert.deepEqual(result.save.bytes, bytes);
  } else {
    assert.fail("last chunk did not complete the save");
  }
});

test("media save: out-of-order, malformed and oversized requests are rejected", () => {
  const assembler = new MediaSaveAssembler();
  assert.deepEqual(
    assembler.begin({
      requestId: 1,
      fileName: "clip.mp4",
      totalBytes: MEDIA_SAVE_CHUNK_BYTES + 1,
      chunkCount: 2,
    }),
    { ok: true },
  );
  const outOfOrder = assembler.chunk({ requestId: 1, index: 1, base64: base64(Buffer.alloc(1)) });
  assert.ok("error" in outOfOrder);

  assert.deepEqual(
    assembler.begin({
      requestId: 2,
      fileName: "clip.mp4",
      totalBytes: MAX_MEDIA_SAVE_BYTES + 1,
      chunkCount: mediaSaveChunkCount(MAX_MEDIA_SAVE_BYTES + 1),
    }),
    { error: "Media is larger than the 256 MB save limit" },
  );

  assert.deepEqual(
    assembler.begin({
      requestId: 3,
      fileName: "clip.mp4",
      totalBytes: MEDIA_SAVE_CHUNK_BYTES,
      chunkCount: 2,
    }),
    { error: "Media save chunk count does not match its byte length" },
  );
});

test("media save: a wrong byte length aborts the request and allows a retry", () => {
  const assembler = new MediaSaveAssembler();
  assembler.begin({
    requestId: 4,
    fileName: "clip.mp4",
    totalBytes: 3,
    chunkCount: 1,
  });
  const wrong = assembler.chunk({ requestId: 4, index: 0, base64: base64(Buffer.alloc(4)) });
  assert.ok("error" in wrong);
  assert.deepEqual(
    assembler.begin({
      requestId: 4,
      fileName: "clip.mp4",
      totalBytes: 3,
      chunkCount: 1,
    }),
    { ok: true },
  );
  const completed = assembler.chunk({ requestId: 4, index: 0, base64: base64(Buffer.alloc(3)) });
  if ("error" in completed) assert.fail(completed.error);
  assert.equal(completed.done, true);
});

test("media save: clear drops partial saves", () => {
  const assembler = new MediaSaveAssembler();
  assembler.begin({ requestId: 5, fileName: "clip.mp4", totalBytes: 3, chunkCount: 1 });
  assembler.clear();
  const result = assembler.chunk({ requestId: 5, index: 0, base64: base64(Buffer.alloc(3)) });
  assert.ok("error" in result);
});
