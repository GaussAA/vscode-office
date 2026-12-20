import assert from "node:assert/strict";
import test from "node:test";
import { parquetWriteBuffer } from "hyparquet-writer";
import { createParquetHandlers } from "@/provider/parquetHandlers";
import type { ByteSource } from "@/common/byteSource";

function generated(): Uint8Array {
  return new Uint8Array(
    parquetWriteBuffer({
      columnData: [
        { name: "id", data: Int32Array.from([1, 2, 3, 4, 5]), type: "INT32" },
        { name: "name", data: ["alpha", "beta", "gamma", "alpha-2", "delta"], type: "STRING" },
        { name: "note", data: ["x", "needle-here", "y", "z", "needle-too"], type: "STRING" },
      ],
    }),
  );
}

function harness(bytes: Uint8Array) {
  const emitted: Array<{ type: string; payload: any }> = [];
  let opens = 0;
  let closes = 0;
  const handlers = createParquetHandlers({
    openSource: async (): Promise<ByteSource> => {
      opens += 1;
      return {
        size: bytes.byteLength,
        read: async (offset, length) => bytes.subarray(offset, offset + length),
        close: () => {
          closes += 1;
        },
      };
    },
    emit: (type, payload) => emitted.push({ type, payload }),
  });
  return {
    handlers,
    emitted,
    stats: () => ({ opens, closes }),
    data: () => emitted.filter((message) => message.type === "parquetFilterData"),
  };
}

test("host filter: answers with matching rows, progress and closes the source", async () => {
  const { handlers, emitted, stats, data } = harness(generated());
  await handlers.filter({
    requestId: 7,
    filters: [{ column: "name", query: "alpha", operator: "contains" }],
  });
  assert.equal(data().length, 1);
  const payload = data()[0]?.payload;
  assert.equal(payload.requestId, 7);
  assert.deepEqual(payload.rows, [0, 3]);
  assert.equal(payload.rowCount, 5);
  assert.equal(payload.cancelled, false);
  assert.equal(stats().opens, 1);
  assert.equal(stats().closes, 1);
  assert.ok(emitted.some((message) => message.type === "parquetFilterProgress"));
});

test("host filter: identical filters are answered from the host memo", async () => {
  const { handlers, data, stats } = harness(generated());
  await handlers.filter({
    requestId: 1,
    filters: [{ column: "name", query: "alpha", operator: "contains" }],
  });
  await handlers.filter({
    requestId: 2,
    filters: [{ column: "name", query: " alpha ", operator: "contains" }],
  });
  assert.equal(data().length, 2);
  assert.equal(stats().opens, 1);
  assert.deepEqual(data()[1]?.payload.rows, [0, 3]);
});

test("host filter: cancelling a running scan answers cancelled and caches nothing", async () => {
  const { handlers, data, stats } = harness(generated());
  const running = handlers.filter({
    requestId: 4,
    filters: [{ column: "name", query: "alpha", operator: "contains" }],
  });
  handlers.cancelFilter({ requestId: 4 });
  await running;
  assert.equal(data().length, 1);
  assert.equal(data()[0]?.payload.cancelled, true);
  assert.deepEqual(data()[0]?.payload.rows, []);
  await handlers.filter({
    requestId: 5,
    filters: [{ column: "name", query: "alpha", operator: "contains" }],
  });
  assert.equal(stats().opens, 2, "a cancelled result must not enter the memo");
});

test("host filter: a bad file answers with an error instead of throwing", async () => {
  const { handlers, data } = harness(new TextEncoder().encode("not a parquet file"));
  await handlers.filter({
    requestId: 9,
    filters: [{ column: "name", query: "alpha", operator: "contains" }],
  });
  assert.equal(data().length, 1);
  assert.equal(data()[0]?.payload.rows, null);
  assert.match(String(data()[0]?.payload.error), /footer != PAR1/);
});
