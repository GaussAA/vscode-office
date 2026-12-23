import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ParquetFileInfo } from "@/common/parquetReader";
import type { ParquetFilterData } from "@/common/parquetFilterTypes";
import { normalizeParquetFilters, type ParquetColumnFilter } from "@/common/parquetFilter";
import { RequestGuard } from "../../util/requestGuard";
import { handler } from "../../util/vscode";

export interface FileFilterState {
  requestId: number;
  loading: boolean;
  rows: number[];
  capped: boolean;
  error: string | null;
}

const EMPTY_FILE_FILTER: FileFilterState = {
  requestId: 0,
  loading: false,
  rows: [],
  capped: false,
  error: null,
};

interface UseParquetRowFiltersOptions {
  fileInfo: ParquetFileInfo | null;
}

/**
 * Owns the transient advanced rules of Find in data and their whole-file host scan.
 *
 * Rules are never persisted and no longer have a page-local mode (ADR-0049). Visibility and
 * paging for both this rule result set and the simple query result set live in
 * `useParquetRowVisibility`; this hook only answers "which rows satisfy these rules?".
 */
export function useParquetRowFilters({ fileInfo }: UseParquetRowFiltersOptions) {
  const [rowFilters, setRowFilters] = useState<ParquetColumnFilter[]>([]);
  const [fileFilter, setFileFilter] = useState<FileFilterState>(EMPTY_FILE_FILTER);
  const filterRequest = useRef(new RequestGuard());

  useEffect(() => {
    handler.on("parquetFilterData", (payload: ParquetFilterData | undefined) => {
      if (!payload || !filterRequest.current.isCurrent(payload.requestId)) return;
      filterRequest.current.settle(payload.requestId);
      if (payload.cancelled) {
        setFileFilter((current) =>
          current.requestId === payload.requestId ? { ...current, loading: false } : current,
        );
        return;
      }
      if (payload.rows === null) {
        setFileFilter({
          requestId: payload.requestId,
          loading: false,
          rows: [],
          capped: false,
          error: payload.error ?? "Failed to filter rows",
        });
        return;
      }
      setFileFilter({
        requestId: payload.requestId,
        loading: false,
        rows: payload.rows,
        capped: payload.capped,
        error: null,
      });
    });
  }, []);

  const cancelPending = useCallback(() => {
    const pending = filterRequest.current.cancel();
    if (pending !== null) handler.emit("parquetFilterCancel", { requestId: pending });
  }, []);

  const clearRowFilters = useCallback(() => {
    cancelPending();
    setFileFilter(EMPTY_FILE_FILTER);
    setRowFilters((current) => (current.length === 0 ? current : []));
  }, [cancelPending]);

  const changeRowFilters = useCallback(
    (next: ParquetColumnFilter[]) => {
      const normalized = normalizeParquetFilters(
        next,
        fileInfo?.columns.map((column) => column.name),
      );
      cancelPending();
      setFileFilter(
        normalized.length > 0 ? { ...EMPTY_FILE_FILTER, loading: true } : EMPTY_FILE_FILTER,
      );
      setRowFilters(normalized);
    },
    [cancelPending, fileInfo],
  );

  const restoreRowFilters = useCallback(
    (filters: ParquetColumnFilter[]) => {
      cancelPending();
      setFileFilter(
        filters.length > 0 ? { ...EMPTY_FILE_FILTER, loading: true } : EMPTY_FILE_FILTER,
      );
      setRowFilters(filters);
    },
    [cancelPending],
  );

  const rulesActive = rowFilters.length > 0;
  const rulesReady =
    rulesActive && !fileFilter.loading && fileFilter.error === null && fileFilter.requestId > 0;

  // Rules are whole-file host work. A newer rule set cancels the previous scan; a reply that
  // no longer matches the guard is ignored.
  useEffect(() => {
    if (!rulesActive || !fileInfo) return;
    const guard = filterRequest.current;
    const requestId = guard.issue();
    handler.emit("parquetFilter", { requestId, filters: rowFilters });
    return () => {
      const pending = guard.cancel();
      if (pending !== null) handler.emit("parquetFilterCancel", { requestId: pending });
    };
  }, [rulesActive, rowFilters, fileInfo]);

  const filteredColumnNames = useMemo(
    () => new Set(rowFilters.map((filter) => filter.column)),
    [rowFilters],
  );

  return {
    rowFilters,
    fileFilter,
    rulesActive,
    rulesReady,
    filteredColumnNames,
    changeRowFilters,
    clearRowFilters,
    resetRowFilters: clearRowFilters,
    restoreRowFilters,
  };
}
