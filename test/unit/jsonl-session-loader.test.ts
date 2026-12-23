import assert from "node:assert/strict";
import test from "node:test";
import type { ByteSource } from "@/common/byteSource";
import { JsonlSessionLoader } from "@/provider/jsonlSessionLoader";
import { memoryByteSource } from "@/service/jsonlFile";
import { JsonlIndexCancelled } from "@/service/jsonlIndexCancelled";
import type { JsonlSession } from "@/service/jsonlSession";

const encoder = new TextEncoder();
const lines = (count: number): string =>
  Array.from({ length: count }, (_, index) => JSON.stringify({ id: index })).join("\n");
const bytesOf = (count: number): Uint8Array => encoder.encode(lines(count));

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

/** A memory source whose first read waits until the test releases it. */
function gatedSource(text: string) {
  const bytes = encoder.encode(text);
  const firstRead = deferred();
  const readStarted = deferred();
  const state = { closed: false, reads: 0 };
  const source: ByteSource = {
    size: bytes.byteLength,
    async read(offset, length) {
      state.reads++;
      if (state.reads === 1) {
        readStarted.resolve();
        await firstRead.promise;
      }
      return bytes.subarray(offset, Math.min(bytes.byteLength, offset + length));
    },
    close() {
      state.closed = true;
    },
  };
  return {
    source,
    ready: readStarted.promise,
    release: () => firstRead.resolve(),
    state,
  };
}

const fingerprint = { key: "doc:jsonl", size: 100, mtimeMs: 1 };

async function isCancelled(promise: Promise<JsonlSession>): Promise<void> {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, "JsonlIndexCancelled");
    assert.ok(error instanceof JsonlIndexCancelled);
    return true;
  });
}

test("loader: clear during an in-flight build drops the stale result and does not write its index", async () => {
  const staleSource = gatedSource(lines(2));
  let opened = 0;
  const writes: Array<{ lineCount: number }> = [];
  let clears = 0;
  const cache = {
    get: async () => null,
    set: async (_fingerprint: typeof fingerprint, index: { lineCount: number }) => {
      writes.push({ lineCount: index.lineCount });
      return true;
    },
    clear: async () => {
      clears++;
    },
  };
  const loader = new JsonlSessionLoader<object>({
    cache,
    fingerprint: async () => fingerprint,
    openSource: async () => (opened++ === 0 ? staleSource.source : memoryByteSource(bytesOf(5))),
  });
  const document = {};
  const staleOpen = loader.open(document);
  await staleSource.ready;

  await loader.clearCaches();
  staleSource.release();
  await isCancelled(staleOpen);

  assert.equal(staleSource.state.closed, true, "the discarded source must not leak its handle");
  assert.deepEqual(writes, [], "cleared cache must not be repopulated by the stale build");
  assert.equal(clears, 1);

  const fresh = await loader.open(document);
  assert.equal(fresh.lineCount, 5, "the next request reflects the post-clear state");
  assert.deepEqual(writes, [{ lineCount: 5 }]);
});

test("loader: a newer reload supersedes the in-flight open and the stale result is not cached", async () => {
  const staleSource = gatedSource(lines(2));
  let opened = 0;
  const writes: Array<{ lineCount: number }> = [];
  const cache = {
    get: async () => null,
    set: async (_fingerprint: typeof fingerprint, index: { lineCount: number }) => {
      writes.push({ lineCount: index.lineCount });
      return true;
    },
    clear: async () => {},
  };
  const loader = new JsonlSessionLoader<object>({
    cache,
    fingerprint: async () => fingerprint,
    openSource: async () => (opened++ === 0 ? staleSource.source : memoryByteSource(bytesOf(7))),
  });
  const document = {};
  const staleOpen = loader.open(document);
  await staleSource.ready;

  const fresh = await loader.open(document, { replace: true });
  assert.equal(fresh.lineCount, 7);
  assert.deepEqual(writes, [{ lineCount: 7 }]);

  staleSource.release();
  await isCancelled(staleOpen);
  assert.deepEqual(writes, [{ lineCount: 7 }], "the superseded build must not write its index");
  assert.equal(staleSource.state.closed, true);
});

test("loader: after clear, a new request does not join or wait for the invalidated promise", async () => {
  const staleSource = gatedSource(lines(2));
  let opened = 0;
  const writes: Array<{ lineCount: number }> = [];
  const cache = {
    get: async () => null,
    set: async (_fingerprint: typeof fingerprint, index: { lineCount: number }) => {
      writes.push({ lineCount: index.lineCount });
      return true;
    },
    clear: async () => {},
  };
  const loader = new JsonlSessionLoader<object>({
    cache,
    fingerprint: async () => fingerprint,
    openSource: async () => (opened++ === 0 ? staleSource.source : memoryByteSource(bytesOf(3))),
  });
  const document = {};
  const staleOpen = loader.open(document);
  await staleSource.ready;
  await loader.clearCaches();

  let fresh: JsonlSession | undefined;
  const outcome = await Promise.race([
    loader.open(document).then((session) => {
      fresh = session;
      return "resolved" as const;
    }),
    new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 250)),
  ]);
  staleSource.release();
  await isCancelled(staleOpen);

  assert.equal(outcome, "resolved", "the fresh open waited for the stale in-flight promise");
  assert.equal(fresh?.lineCount, 3);
  assert.deepEqual(writes, [{ lineCount: 3 }]);
});

test("loader: clear waits for an already-started cache write before clearing the disk cache", async () => {
  const source = memoryByteSource(bytesOf(2));
  const setStarted = deferred();
  const setGate = deferred();
  const events: string[] = [];
  const cache = {
    get: async () => null,
    set: async () => {
      events.push("set:start");
      setStarted.resolve();
      await setGate.promise;
      events.push("set:end");
      return true;
    },
    clear: async () => {
      events.push("clear:start");
      events.push("clear:end");
    },
  };
  const loader = new JsonlSessionLoader<object>({
    cache,
    fingerprint: async () => fingerprint,
    openSource: async () => source,
  });
  const staleOpen = loader.open({});
  await setStarted.promise;

  const clearing = loader.clearCaches();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(events, ["set:start"], "clear must wait for the stale write it would erase");

  setGate.resolve();
  await clearing;
  await isCancelled(staleOpen);
  assert.deepEqual(events, ["set:start", "set:end", "clear:start", "clear:end"]);
});

test("loader: concurrent opens that are not reloads still share one in-flight build", async () => {
  const source = gatedSource(lines(4));
  let opened = 0;
  let writes = 0;
  const cache = {
    get: async () => null,
    set: async () => {
      writes++;
      return true;
    },
    clear: async () => {},
  };
  const loader = new JsonlSessionLoader<object>({
    cache,
    fingerprint: async () => fingerprint,
    openSource: async () => {
      opened++;
      return source.source;
    },
  });
  const document = {};
  const first = loader.open(document);
  await source.ready;
  const second = loader.open(document);
  source.release();
  const [a, b] = await Promise.all([first, second]);

  assert.equal(a, b);
  assert.equal(opened, 1);
  assert.equal(writes, 1);
});
