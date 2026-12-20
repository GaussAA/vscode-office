import { useCallback, useEffect, useRef, useState } from "react";
import type { ParquetFileInfo } from "@/common/parquetReader";
import { useParquetInspection } from "./useParquetInspection.ts";

export interface ParquetInspected {
  row: number;
  column: string;
  value: unknown;
}

/**
 * Owns the inspected cell, its bounded presentation model and the Copy receipt. Selection and
 * keyboard navigation consume this state without taking over the value panel itself.
 */
export function useParquetInspector(fileInfo: ParquetFileInfo | null) {
  const [inspected, setInspected] = useState<ParquetInspected | null>(null);
  const inspection = useParquetInspection(inspected, fileInfo?.columns ?? []);
  const getFullText = inspection.fullText;
  /** Briefly true right after a copy, so the button can answer instead of staying silent. */
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);

  /** One copy path: clipboard, then a receipt. Silence after "Copy" reads as "nothing happened". */
  const copyValue = useCallback((text: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(true);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const clearInspected = useCallback(() => setInspected(null), []);

  return {
    inspected,
    setInspected,
    clearInspected,
    inspection,
    getFullText,
    copied,
    copyValue,
  };
}
