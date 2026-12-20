import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ParquetFileInfo } from "@/common/parquetReader";
import type { ParquetFilterData } from "@/common/parquetFilterTypes";
import { normalizeParquetFilters, type ParquetColumnFilter } from "@/common/parquetFilter";
import { RequestGuard } from "../../util/requestGuard";
import { handler } from "../../util/vscode";
import { saveParquetUi } from "./parquetUiState";

export interface FileFilterState {
  requestId: number;
  loading: boolean;
  rows: number[];
  capped: boolean;
  error: string | null;
}

export interface MatchedParquetPage {
  page: number;
  rows: number[];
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
  documentKey?: string;
  page: number;
  pageSize: number;
  totalPages: number;
  goToPage: (next: number | ((current: number) => number)) => void;
}

/**
 * Owns page-local filters and the whole-file scan lifecycle. The viewer keeps only the
 * composition: this hook owns persisted filters, the host request guard, matching pages and
 * the filtered pager mapping.
 */
export function useParquetRowFilters({
  fileInfo,
  documentKey,
  page,
  pageSize,
  totalPages,
  goToPage,
}: UseParquetRowFiltersOptions) {
  const [rowFilters, setRowFilters] = useState<ParquetColumnFilter[]>([]);
  const [filterScope, setFilterScope] = useState<"page" | "file">("page");
  const [fileFilter, setFileFilter] = useState<FileFilterState>(EMPTY_FILE_FILTER);
  const filterRequest = useRef(new RequestGuard());
  const pageRef = useRef(0);
  const pageSizeRef = useRef(1);
  const goToPageRef = useRef(goToPage);

  useEffect(() => {
    pageRef.current = page;
    pageSizeRef.current = pageSize;
    goToPageRef.current = goToPage;
  });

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
      if (payload.rows.length > 0) {
        const size = Math.max(1, pageSizeRef.current);
        const currentPage = Math.floor(pageRef.current / size);
        if (!payload.rows.some((row) => Math.floor(row / size) === currentPage)) {
          goToPageRef.current(Math.floor(payload.rows[0] / size));
        }
      }
    });
  }, []);

  const clearRowFilters = useCallback(() => {
    const pending = filterRequest.current.cancel();
    if (pending !== null) handler.emit("parquetFilterCancel", { requestId: pending });
    setFileFilter(EMPTY_FILE_FILTER);
    setRowFilters((current) => (current.length === 0 ? current : []));
    if (documentKey) saveParquetUi(documentKey, { rowFilters: [] });
  }, [documentKey]);

  const changeRowFilters = useCallback(
    (next: ParquetColumnFilter[]) => {
      const normalized = normalizeParquetFilters(
        next,
        fileInfo?.columns.map((column) => column.name),
      );
      const pending = filterRequest.current.cancel();
      if (pending !== null) handler.emit("parquetFilterCancel", { requestId: pending });
      setFileFilter(
        filterScope === "file" && normalized.length > 0
          ? { ...EMPTY_FILE_FILTER, loading: true }
          : EMPTY_FILE_FILTER,
      );
      setRowFilters(normalized);
      if (documentKey) saveParquetUi(documentKey, { rowFilters: normalized });
    },
    [documentKey, fileInfo, filterScope],
  );

  const changeFilterScope = useCallback(
    (next: "page" | "file") => {
      const pending = filterRequest.current.cancel();
      if (pending !== null) handler.emit("parquetFilterCancel", { requestId: pending });
      setFileFilter(
        next === "file" && rowFilters.length > 0
          ? { ...EMPTY_FILE_FILTER, loading: true }
          : EMPTY_FILE_FILTER,
      );
      setFilterScope(next);
    },
    [rowFilters.length],
  );

  const resetRowFilters = useCallback(() => {
    filterRequest.current.cancel();
    setRowFilters([]);
    setFilterScope("page");
    setFileFilter(EMPTY_FILE_FILTER);
  }, []);

  const restoreRowFilters = useCallback((filters: ParquetColumnFilter[]) => {
    filterRequest.current.cancel();
    setRowFilters(filters);
    setFilterScope("page");
    setFileFilter(EMPTY_FILE_FILTER);
  }, []);

  const filteredColumnNames = useMemo(
    () => new Set(rowFilters.map((filter) => filter.column)),
    [rowFilters],
  );

  const fileFilterActive = filterScope === "file" && rowFilters.length > 0;
  /** Original pages that contain at least one whole-file match, in row order. */
  const matchedPages = useMemo<MatchedParquetPage[]>(() => {
    if (!fileFilterActive || fileFilter.rows.length === 0) return [];
    const pages: MatchedParquetPage[] = [];
    for (const row of fileFilter.rows) {
      const pageIndex = Math.floor(row / pageSize);
      const last = pages[pages.length - 1];
      if (last && last.page === pageIndex) last.rows.push(row);
      else pages.push({ page: pageIndex, rows: [row] });
    }
    return pages;
  }, [fileFilterActive, fileFilter.rows, pageSize]);
  const currentMatchedPageIndex = matchedPages.findIndex((candidate) => candidate.page === page);
  const displayedPage = fileFilterActive ? Math.max(0, currentMatchedPageIndex) : page;
  const displayedPageCount = fileFilterActive ? Math.max(1, matchedPages.length) : totalPages;

  const goToDisplayedPage = useCallback(
    (next: number | ((current: number) => number)) => {
      if (!fileFilterActive || matchedPages.length === 0) {
        goToPage(next);
        return;
      }
      const currentIndex = Math.max(
        0,
        matchedPages.findIndex((candidate) => candidate.page === page),
      );
      const resolved = typeof next === "function" ? next(currentIndex) : next;
      const clamped = Math.max(0, Math.min(matchedPages.length - 1, resolved));
      if (matchedPages[clamped].page !== page) goToPage(matchedPages[clamped].page);
    },
    [fileFilterActive, matchedPages, page, goToPage],
  );

  // Whole-file scans are host work. A newer filter/scope cancels the previous scan; a reply
  // that no longer matches the guard is ignored. The current page stays page-filtered while
  // the scan runs, so typing never leaves the table blank.
  useEffect(() => {
    const guard = filterRequest.current;
    if (!fileFilterActive || !fileInfo) return;
    const requestId = guard.issue();
    handler.emit("parquetFilter", { requestId, filters: rowFilters });
    return () => {
      const pending = guard.cancel();
      if (pending !== null) handler.emit("parquetFilterCancel", { requestId: pending });
    };
  }, [fileFilterActive, rowFilters, fileInfo]);

  return {
    rowFilters,
    filterScope,
    fileFilter,
    fileFilterActive,
    matchedPages,
    currentMatchedPageIndex,
    displayedPage,
    displayedPageCount,
    filteredColumnNames,
    clearRowFilters,
    changeRowFilters,
    changeFilterScope,
    resetRowFilters,
    restoreRowFilters,
    goToDisplayedPage,
  };
}
