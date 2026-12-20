import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ParquetFileInfo } from "@/common/parquetReader";
import type { ParquetSession } from "./parquetSession";

function schedulePrefetch(run: () => void): () => void {
  if (typeof requestIdleCallback === "function") {
    const handle = requestIdleCallback(run, { timeout: 1_500 });
    return () => cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(run, 250);
  return () => window.clearTimeout(handle);
}

interface UseParquetPageDataOptions {
  sessionRef: RefObject<ParquetSession | null>;
  fileInfo: ParquetFileInfo | null;
  page: number;
  reloadToken: number;
  onPageLoaded: (start: number, loaded: number) => void;
  onError: (message: string) => void;
}

/**
 * Owns the loaded page snapshot and the page-loading effect. The session still owns page
 * arithmetic and caching; this hook only mirrors the current page and cancels superseded loads.
 */
export function useParquetPageData({
  sessionRef,
  fileInfo,
  page,
  reloadToken,
  onPageLoaded,
  onError,
}: UseParquetPageDataOptions) {
  const [pageRows, setPageRows] = useState<Record<string, unknown>[]>([]);
  const [loadedPage, setLoadedPage] = useState(0);
  const [loadedStart, setLoadedStart] = useState(0);
  const [pageLoading, setPageLoading] = useState(false);
  const onPageLoadedRef = useRef(onPageLoaded);

  useEffect(() => {
    onPageLoadedRef.current = onPageLoaded;
  }, [onPageLoaded]);

  const resetPageData = useCallback(() => {
    setPageRows([]);
    setLoadedPage(0);
    setLoadedStart(0);
    setPageLoading(false);
  }, []);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;
    setPageLoading(true);
    // Aborted from the cleanup rather than flipping a captured `let`: the session already
    // guards staleness, this only stops a superseded page from writing state.
    const controller = new AbortController();
    let cancelPrefetch: (() => void) | undefined;
    void session
      .showPage(page)
      .then((snapshot) => {
        if (controller.signal.aborted || snapshot.stale) return;
        setPageRows(snapshot.rows);
        setLoadedPage(page);
        setLoadedStart(snapshot.start);
        onPageLoadedRef.current(snapshot.start, snapshot.rows.length);
        setPageLoading(false);
        // Prefetch only once this page is on screen. Idle time keeps a cache hit fast.
        cancelPrefetch = schedulePrefetch(() => {
          if (!controller.signal.aborted) session.prefetch(page + 1);
        });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setPageLoading(false);
        onError(cause instanceof Error ? cause.message : "Failed to read rows");
      });
    return () => {
      controller.abort();
      cancelPrefetch?.();
    };
  }, [fileInfo, page, reloadToken, sessionRef, onError]);

  return { pageRows, loadedPage, loadedStart, pageLoading, resetPageData };
}
