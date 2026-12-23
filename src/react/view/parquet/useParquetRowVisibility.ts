import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ParquetColumnFilter } from "@/common/parquetFilter";
import type { FileFilterState } from "./useParquetRowFilters";

export interface MatchedParquetPage {
  page: number;
  rows: number[];
}

interface UseParquetRowVisibilityOptions {
  page: number;
  pageSize: number;
  totalPages: number;
  goToPage: (next: number | ((current: number) => number)) => void;
  /** Rows from a finished whole-file query; null while the query is not settled. */
  queryRows: ReadonlySet<number> | null;
  onlyMatchingRows: boolean;
  rowFilters: ParquetColumnFilter[];
  fileFilter: FileFilterState;
  rulesReady: boolean;
}

/**
 * Turns the active Find in data mode into one row set and an original-page pager.
 *
 * Rules win when present; otherwise Only matching rows uses the finished query's hit rows.
 * With no active mode this is the unfiltered file. A page is navigation only and every kept
 * row keeps its absolute file row number.
 */
export function useParquetRowVisibility({
  page,
  pageSize,
  totalPages,
  goToPage,
  queryRows,
  onlyMatchingRows,
  rowFilters,
  fileFilter,
  rulesReady,
}: UseParquetRowVisibilityOptions) {
  const pageRef = useRef(page);
  const goToPageRef = useRef(goToPage);
  useEffect(() => {
    pageRef.current = page;
    goToPageRef.current = goToPage;
  });

  const activeRows = useMemo<ReadonlySet<number> | null>(() => {
    if (rowFilters.length > 0) return rulesReady ? new Set(fileFilter.rows) : null;
    if (onlyMatchingRows && queryRows !== null) return queryRows;
    return null;
  }, [rowFilters.length, rulesReady, fileFilter.rows, onlyMatchingRows, queryRows]);
  const filterActive = activeRows !== null;

  /** Original pages that contain at least one visible row, in row order. */
  const matchedPages = useMemo<MatchedParquetPage[]>(() => {
    if (!activeRows || activeRows.size === 0) return [];
    const pages: MatchedParquetPage[] = [];
    const sorted = [...activeRows].sort((left, right) => left - right);
    for (const row of sorted) {
      const pageIndex = Math.floor(row / pageSize);
      const last = pages[pages.length - 1];
      if (last && last.page === pageIndex) last.rows.push(row);
      else pages.push({ page: pageIndex, rows: [row] });
    }
    return pages;
  }, [activeRows, pageSize]);
  const currentMatchedPageIndex = matchedPages.findIndex((candidate) => candidate.page === page);
  const displayedPage = filterActive ? Math.max(0, currentMatchedPageIndex) : page;
  const displayedPageCount = filterActive ? Math.max(1, matchedPages.length) : totalPages;

  const goToDisplayedPage = useCallback(
    (next: number | ((current: number) => number)) => {
      if (!filterActive || matchedPages.length === 0) {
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
    [filterActive, matchedPages, page, goToPage],
  );

  // A new result set (or a new page size, which changes page cuts) should land on the first
  // original page with a match if the current page has none.
  useEffect(() => {
    if (!filterActive || matchedPages.length === 0) return;
    if (currentMatchedPageIndex >= 0) return;
    const target = matchedPages[0].page;
    if (target !== pageRef.current) goToPageRef.current(target);
  }, [filterActive, matchedPages, currentMatchedPageIndex]);

  return {
    activeRows,
    filterActive,
    matchedPages,
    currentMatchedPageIndex,
    displayedPage,
    displayedPageCount,
    goToDisplayedPage,
  };
}
