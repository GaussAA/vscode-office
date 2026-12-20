import type { FileMetaData } from "hyparquet";

/** Main → worker: setup, read requests, and answers to slice requests. */
export type ParquetWorkerRequest =
  | { type: "init"; metadata: FileMetaData; byteLength: number; utf8: boolean }
  | { type: "read"; id: number; start: number; end: number }
  | { type: "sliceResult"; id: number; buffer: ArrayBuffer }
  | { type: "sliceError"; id: number; message: string };

/** Worker → main: byte-range requests, decoded rows, and read failures. */
export type ParquetWorkerResponse =
  | { type: "sliceRequest"; id: number; start: number; end: number }
  | {
      type: "rows";
      id: number;
      rows: Record<string, unknown>[];
      /** Large strings whose chunks follow in separate `textChunk` messages. */
      largeTexts?: { id: number; chunkCount: number }[];
    }
  | { type: "textChunk"; readId: number; textId: number; index: number; chunk: string }
  | { type: "error"; id?: number; message: string };
