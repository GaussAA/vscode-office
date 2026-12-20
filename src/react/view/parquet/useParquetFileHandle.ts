import { useCallback, useRef } from "react";
import type { ParquetFileInfo } from "@/common/parquetReader";
import type { ParquetRowsReader } from "./parquetWorkerClient.ts";
import type { ParquetSession } from "./parquetSession.ts";

/**
 * Owns the mutable handles for the currently open document. Hooks that only need to observe a
 * handle receive the ref; file-open orchestration goes through the mutator callbacks so the
 * handles stay owned in one place.
 */
export function useParquetFileHandle() {
  const fileInfoRef = useRef<ParquetFileInfo | null>(null);
  const sessionRef = useRef<ParquetSession | null>(null);
  const rowsReaderRef = useRef<ParquetRowsReader | null>(null);

  const attachFileInfo = useCallback((info: ParquetFileInfo | null) => {
    fileInfoRef.current = info;
  }, []);
  const attachSession = useCallback((session: ParquetSession | null) => {
    sessionRef.current = session;
  }, []);
  const attachRowsReader = useCallback((reader: ParquetRowsReader | null) => {
    rowsReaderRef.current = reader;
  }, []);
  const resetSession = useCallback(() => {
    sessionRef.current?.reset();
    sessionRef.current = null;
  }, []);
  const disposeRowsReader = useCallback(() => {
    rowsReaderRef.current?.dispose();
    rowsReaderRef.current = null;
  }, []);

  return {
    fileInfoRef,
    sessionRef,
    attachFileInfo,
    attachSession,
    attachRowsReader,
    resetSession,
    disposeRowsReader,
  };
}
