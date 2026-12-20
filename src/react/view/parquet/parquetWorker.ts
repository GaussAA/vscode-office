import type { AsyncBuffer, FileMetaData } from "hyparquet";
import { readParquetRows } from "@/common/parquetReader";
import type { ParquetWorkerRequest, ParquetWorkerResponse } from "./parquetWorkerProtocol";

interface WorkerScope {
  postMessage(message: ParquetWorkerResponse): void;
  onmessage: ((event: MessageEvent<ParquetWorkerRequest>) => void) | null;
}

const scope = self as unknown as WorkerScope;
let metadata: FileMetaData | null = null;
let utf8 = false;
let byteLength = 0;
let nextSlice = 0;
let file: AsyncBuffer | null = null;
const slices = new Map<
  number,
  { resolve: (buffer: ArrayBuffer) => void; reject: (error: Error) => void }
>();

function makeFile(): AsyncBuffer {
  return {
    byteLength,
    slice(start: number, end?: number): Promise<ArrayBuffer> {
      const id = ++nextSlice;
      return new Promise<ArrayBuffer>((resolve, reject) => {
        slices.set(id, { resolve, reject });
        scope.postMessage({
          type: "sliceRequest",
          id,
          start,
          end: end ?? byteLength,
        });
      });
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "init") {
    metadata = message.metadata;
    byteLength = message.byteLength;
    utf8 = message.utf8;
    file = makeFile();
    return;
  }
  if (message.type === "sliceResult") {
    const pending = slices.get(message.id);
    if (!pending) return;
    slices.delete(message.id);
    pending.resolve(message.buffer);
    return;
  }
  if (message.type === "sliceError") {
    const pending = slices.get(message.id);
    if (!pending) return;
    slices.delete(message.id);
    pending.reject(new Error(message.message));
    return;
  }
  if (message.type === "read") {
    if (!metadata || !file) {
      scope.postMessage({
        type: "error",
        id: message.id,
        message: "Parquet worker was not initialised",
      });
      return;
    }
    readParquetRows(file, metadata, message.start, message.end, { utf8 })
      .then((rows) => scope.postMessage({ type: "rows", id: message.id, rows }))
      .catch((error: unknown) =>
        scope.postMessage({
          type: "error",
          id: message.id,
          message: errorMessage(error),
        }),
      );
  }
};
