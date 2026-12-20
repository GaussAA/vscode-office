import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AsyncBuffer, FileMetaData } from "hyparquet";
import { openParquetFile } from "@/common/parquetReader";
import { createLargeTextPlaceholder, largeTextToString, type LargeText } from "@/common/largeText";
import {
  ParquetWorkerClient,
  createParquetRowsReader,
  type ParquetWorkerLike,
} from "@/react/view/parquet/parquetWorkerClient";
import type {
  ParquetWorkerRequest,
  ParquetWorkerResponse,
} from "@/react/view/parquet/parquetWorkerProtocol";

type Behavior = (
  message: ParquetWorkerRequest,
  reply: (message: ParquetWorkerResponse) => void,
) => void;

class FakeWorker implements ParquetWorkerLike {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  terminated = false;

  constructor(private readonly behavior: Behavior) {}

  postMessage(message: unknown): void {
    this.behavior(message as ParquetWorkerRequest, (response) => {
      queueMicrotask(() => this.onmessage?.({ data: response } as MessageEvent));
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

async function smallFileInfo() {
  const path = fileURLToPath(new URL("../fixtures/parquet/single-row.parquet", import.meta.url));
  const bytes = readFileSync(path);
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return openParquetFile(buffer as ArrayBuffer);
}

test("parquet worker client: reads ask the main thread for ranges and resolve rows", async () => {
  let initialized: ParquetWorkerRequest | null = null;
  let readId = 0;
  const file: AsyncBuffer = {
    byteLength: 8,
    async slice(start, end) {
      return Uint8Array.from([0, 1, 2, 3, 4, 5, 6, 7]).slice(start, end).buffer;
    },
  };
  const worker = new FakeWorker((message, reply) => {
    if (message.type === "init") {
      initialized = message;
      return;
    }
    if (message.type === "read") {
      readId = message.id;
      reply({ type: "sliceRequest", id: 41, start: 0, end: 4 });
      return;
    }
    if (message.type === "sliceResult") {
      const bytes = new Uint8Array(message.buffer);
      reply({
        type: "rows",
        id: readId,
        rows: [{ first: bytes[0], length: bytes.length }],
      });
    }
  });
  const client = new ParquetWorkerClient(file, {} as FileMetaData, {
    createWorker: () => worker,
  });
  assert.deepEqual(initialized, {
    type: "init",
    metadata: {},
    byteLength: 8,
    utf8: false,
  });
  assert.deepEqual(await client.readRows(0, 1), [{ first: 0, length: 4 }]);
  client.dispose();
  assert.equal(worker.terminated, true);
});

test("parquet rows reader: a worker failure falls back to the main-thread decoder", async () => {
  const info = await smallFileInfo();
  let readId = 0;
  const worker = new FakeWorker((message, reply) => {
    if (message.type === "read") {
      readId = message.id;
      reply({ type: "error", id: readId, message: "worker could not start" });
    }
  });
  const reader = createParquetRowsReader(info, { createWorker: () => worker });
  assert.equal(reader.mode, "worker");
  const rows = await reader.readRows(0, 1);
  assert.equal(rows.length, 1);
  assert.equal(reader.mode, "main");
  assert.equal(worker.terminated, true);
  reader.dispose();
});

test("parquet rows reader: a worker constructor failure uses the main-thread decoder", async () => {
  const info = await smallFileInfo();
  const reader = createParquetRowsReader(info, {
    createWorker: () => {
      throw new Error("Worker is blocked");
    },
  });
  assert.equal(reader.mode, "main");
  assert.equal((await reader.readRows(0, 1)).length, 1);
  reader.dispose();
});

test("parquet worker client: large text arrives as chunks and resolves after the last chunk", async () => {
  const split = createLargeTextPlaceholder("abcdef", 7, 3, 3);
  assert.ok(split);
  const file: AsyncBuffer = { byteLength: 8, slice: async () => new ArrayBuffer(0) };
  const worker = new FakeWorker((message, reply) => {
    if (message.type !== "read") return;
    reply({
      type: "rows",
      id: message.id,
      rows: [{ text: split.placeholder }],
      largeTexts: [{ id: 7, chunkCount: 2 }],
    });
    reply({ type: "textChunk", readId: message.id, textId: 7, index: 1, chunk: "def" });
    reply({ type: "textChunk", readId: message.id, textId: 7, index: 0, chunk: "abc" });
  });
  const client = new ParquetWorkerClient(file, {} as FileMetaData, {
    createWorker: () => worker,
  });
  const rows = await client.readRows(0, 1);
  const value = rows[0].text;
  assert.ok(typeof value === "object" && value !== null);
  assert.equal(largeTextToString(value as LargeText), "abcdef");
  assert.deepEqual((value as { chunks: string[] }).chunks, ["abc", "def"]);
  client.dispose();
});
