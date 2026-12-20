import assert from "node:assert/strict";
import { test } from "node:test";
import { Buffer } from "node:buffer";
import { MEDIA_SAVE_CHUNK_BYTES } from "../../src/common/mediaSaveTypes";
import { sendMediaSave } from "../../src/react/util/mediaSave";

test("media save sender: begin + bounded chunks encode the exact bytes", async () => {
  const bytes = Uint8Array.from(
    { length: MEDIA_SAVE_CHUNK_BYTES + 7 },
    (_, index) => (index * 31) % 256,
  );
  const sent: Array<{ type: string; content: any }> = [];
  const emitter = {
    emit(type: string, content?: unknown) {
      sent.push({ type, content });
    },
  };
  assert.equal(await sendMediaSave(emitter, bytes, "clip.bin"), "sent");
  assert.equal(sent.length, 3);
  assert.equal(sent[0].type, "mediaSave");
  assert.deepEqual(
    {
      fileName: sent[0].content.fileName,
      totalBytes: sent[0].content.totalBytes,
      chunkCount: sent[0].content.chunkCount,
    },
    { fileName: "clip.bin", totalBytes: bytes.byteLength, chunkCount: 2 },
  );
  assert.equal(sent[1].type, "mediaSaveChunk");
  assert.equal(sent[1].content.index, 0);
  assert.equal(sent[2].content.index, 1);
  const decoded = Buffer.concat([
    Buffer.from(sent[1].content.base64, "base64"),
    Buffer.from(sent[2].content.base64, "base64"),
  ]);
  assert.deepEqual(new Uint8Array(decoded), bytes);
});

test("media save sender: one small value is one chunk", async () => {
  const sent: Array<{ type: string; content: any }> = [];
  const emitter = {
    emit(type: string, content?: unknown) {
      sent.push({ type, content });
    },
  };
  await sendMediaSave(emitter, Uint8Array.from([1, 2, 3]), "small.bin");
  assert.equal(sent[0].content.chunkCount, 1);
  assert.equal(sent.filter((message) => message.type === "mediaSaveChunk").length, 1);
});
