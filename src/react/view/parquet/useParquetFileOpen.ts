import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import type { OfficeOpenMessage } from "@/common/openPayload";
import { openParquetFile, type ParquetFileInfo } from "@/common/parquetReader";
import { arrayBufferFromPayload } from "../../util/loadOfficeContent.ts";
import { openParquetSource } from "../../util/parquetSource.ts";
import { handler } from "../../util/vscode.ts";
import { clearParquetLocalCaches } from "./parquetCacheStorage.ts";
import { chooseParquetChunkSize, createPrefetchBudget } from "./parquetChunking.ts";
import { describeParquetFailure, findOversizedDictionary } from "./parquetError.ts";
import {
  DETAIL_HEIGHT_DEFAULT,
  DETAIL_MEDIA_RATIO_DEFAULT,
  MIN_ROWS_PER_PAGE,
  SIDER_DEFAULT,
  clampDetailHeight,
  clampDetailMediaRatio,
} from "./parquetLayout.ts";
import { normalizeParquetFilters, type ParquetColumnFilter } from "./parquetPageFilter.ts";
import { loadPersistedRow } from "./parquetPersistence.ts";
import { ParquetSession } from "./parquetSession.ts";
import type { ParquetShareScope } from "./parquetShareCache.ts";
import { loadParquetUi } from "./parquetUiState.ts";
import { createParquetRowsReader, type ParquetRowsReader } from "./parquetWorkerClient.ts";
import type { ParquetSearchScope } from "./useParquetSearch.ts";

/** A virtual document arrives as inline base64; a local one as a fetchable path. */
export type ParquetOpenPayload = Pick<OfficeOpenMessage, "path" | "buffer" | "bufferBase64"> & {
  fileName?: string;
  ext?: string;
  size?: number;
  documentCacheId?: string;
  mtimeMs?: number;
  ctimeMs?: number;
  tooLarge?: boolean;
  /** Clear parquet-derived caches before this document loads (Clear cache with no view open). */
  clearCache?: boolean;
  /** The host could not read the document; surfaced instead of a generic parse failure. */
  error?: string;
};

export interface ParquetTooLarge {
  size: number;
  name: string;
  ext: string;
}

interface UseParquetFileOpenOptions {
  fileInfo: ParquetFileInfo | null;
  error: string | null;
  attachFileInfo: (info: ParquetFileInfo | null) => void;
  attachSession: (session: ParquetSession | null) => void;
  attachRowsReader: (reader: ParquetRowsReader | null) => void;
  resetSession: () => void;
  disposeRowsReader: () => void;
  setFileInfo: Dispatch<SetStateAction<ParquetFileInfo | null>>;
  setError: Dispatch<SetStateAction<string | null>>;
  setPage: Dispatch<SetStateAction<number>>;
  setDocumentKey: Dispatch<SetStateAction<string | undefined>>;
  setFieldFilter: Dispatch<SetStateAction<string>>;
  setSelectedColumns: Dispatch<SetStateAction<number[]>>;
  setShowOnlySelected: Dispatch<SetStateAction<boolean>>;
  setSearchScope: Dispatch<SetStateAction<ParquetSearchScope>>;
  setDetailHeight: Dispatch<SetStateAction<number>>;
  setDetailMediaRatio: Dispatch<SetStateAction<number>>;
  setSiderWidth: (next: number | ((current: number) => number)) => void;
  resetProfileForLoad: () => void;
  loadShares: (scope: ParquetShareScope | null) => void;
  requestProfile: () => void;
  resetPage: () => void;
  clearSelection: () => void;
  setActiveColumn: (position: number | null) => void;
  clearPin: () => void;
  resetSearch: (clearQuery?: boolean) => void;
  resetRowFilters: () => void;
  restoreRowFilters: (filters: ParquetColumnFilter[]) => void;
  /** Snapshot the live advanced rules before a same-document reload resets the hook. */
  getRowFilters: () => ParquetColumnFilter[];
  /** Drop the transient Find mode on a new document; a same-document reload keeps it. */
  resetFindMode: () => void;
}

/**
 * Owns the host open/init handshake, the active file session and row-reader lifecycle, and the
 * per-document UI reset/restore. Feature hooks remain responsible for their own state resets;
 * this hook calls the supplied reset actions in the same order the viewer used to.
 */
export function useParquetFileOpen(options: UseParquetFileOpenOptions) {
  const {
    fileInfo,
    error,
    attachFileInfo,
    attachSession,
    attachRowsReader,
    resetSession,
    disposeRowsReader,
    setFileInfo,
    setError,
    setPage,
    setDocumentKey,
    setFieldFilter,
    setSelectedColumns,
    setShowOnlySelected,
    setSearchScope,
    setDetailHeight,
    setDetailMediaRatio,
    setSiderWidth,
    resetProfileForLoad,
    loadShares,
    requestProfile,
    resetPage,
    clearSelection,
    setActiveColumn,
    clearPin,
    resetSearch,
    resetRowFilters,
    restoreRowFilters,
    getRowFilters,
    resetFindMode,
  } = options;

  const [loading, setLoading] = useState(false);
  /** Shown in the error state too: that is the one state where the chrome is gone. */
  const [fileName, setFileName] = useState("");
  /** Set when the host refused to inline an oversized virtual document. */
  const [tooLarge, setTooLarge] = useState<ParquetTooLarge | null>(null);
  /** True once the user answered "open anyway": the retry must not be gated again. */
  const forcedRef = useRef(false);
  const lastPathRef = useRef<string | undefined>(undefined);
  /** Last path that actually opened, so a repeated open for it is a reload. */
  const loadedPathRef = useRef<string | undefined>(undefined);
  /** Every open invalidates older reads; only the newest generation may touch the view. */
  const loadGenerationRef = useRef(0);

  const loadParquet = useCallback(
    async (payload: ParquetOpenPayload, handshake: { generation: number; reload: boolean }) => {
      const { generation, reload } = handshake;
      const isCurrent = () => generation === loadGenerationRef.current;
      const reloadRules = reload ? getRowFilters() : [];
      if (!reload) resetFindMode();
      if (payload.clearCache) {
        // The command ran while no parquet view was open; this is the first chance to reach
        // localStorage. Clear before the reset below so no old share/layout can be painted.
        clearParquetLocalCaches();
        setSiderWidth(SIDER_DEFAULT);
        setDetailHeight(DETAIL_HEIGHT_DEFAULT);
        setDetailMediaRatio(DETAIL_MEDIA_RATIO_DEFAULT);
      }
      setLoading(true);
      setError(null);
      setFileInfo(null);
      resetProfileForLoad();
      attachFileInfo(null);
      resetSession();
      disposeRowsReader();
      resetPage();
      clearSelection();
      setActiveColumn(null);
      clearPin();
      // A reload drops stale hits (they describe the old bytes) but keeps the query text so
      // the reader can rerun it. A first open still starts from an empty query.
      resetSearch(!reload);
      // Clear the UI scope before resetting the page, otherwise the reset would be persisted
      // against the document we are leaving.
      setDocumentKey(undefined);
      setFieldFilter("");
      resetRowFilters();
      setPage(0);
      setDetailHeight(DETAIL_HEIGHT_DEFAULT);
      setDetailMediaRatio(DETAIL_MEDIA_RATIO_DEFAULT);
      try {
        if (payload.error) throw new Error(payload.error);
        // Files arrive either as an inline base64 payload (virtual documents) or as a
        // fetchable URI. For URIs we probe Range support so hyparquet pulls only the
        // footer and the pages it needs, instead of the whole file.
        const info =
          payload.bufferBase64 || payload.buffer?.length
            ? await openParquetFile(arrayBufferFromPayload(payload))
            : await openParquetFile((await openParquetSource(payload.path ?? "")).file);
        // The source read is async: a newer open may have replaced this one while it ran.
        // Its reader/metadata belong to a generation the view no longer shows.
        if (!isCurrent()) return;
        const oversized = findOversizedDictionary(info.metadata);
        if (oversized) {
          const mib = Math.round(oversized.bytes / 1024 / 1024);
          throw new Error(
            `invalid zstd data: column "${oversized.column}" has a ${mib} MiB dictionary page; rewrite with row_group_size=1000`,
          );
        }
        attachFileInfo(info);
        setFileInfo(info);
        // Per-file UI state uses the stable document identity, not the per-session webview
        // path. A legacy path-keyed row is read once for migration; layout/shares keep their
        // own stores.
        const cacheId = payload.documentCacheId ?? payload.path;
        setDocumentKey(cacheId);
        const ui = loadParquetUi(cacheId);
        setDetailHeight(clampDetailHeight(ui?.detailHeight ?? DETAIL_HEIGHT_DEFAULT));
        setDetailMediaRatio(
          clampDetailMediaRatio(ui?.detailMediaRatio ?? DETAIL_MEDIA_RATIO_DEFAULT),
        );
        setFieldFilter(ui?.fieldFilter ?? "");
        restoreRowFilters(
          normalizeParquetFilters(
            reloadRules,
            info.columns.map((column) => column.name),
          ),
        );
        const restoredSelection = (ui?.selectedColumns ?? []).filter(
          (position) => position < info.columns.length,
        );
        setSelectedColumns(restoredSelection);
        setShowOnlySelected((ui?.showOnlySelected ?? false) && restoredSelection.length > 0);
        // "Current column" needs an active column, and selection is not persisted; opening a
        // document always starts from the all-columns scope.
        setSearchScope(ui?.searchScope === "visible" ? "visible" : "all");
        // Only load the cached shares once the document has opened: the fingerprint describes
        // this file. Inline bytes have no stable identity, so they never get a cache scope.
        const shareScope =
          payload.mtimeMs !== undefined &&
          !payload.bufferBase64 &&
          !payload.buffer &&
          payload.documentCacheId
            ? {
                key: payload.documentCacheId,
                size: payload.size,
                mtimeMs: payload.mtimeMs,
                ...(payload.ctimeMs !== undefined ? { ctimeMs: payload.ctimeMs } : {}),
              }
            : null;
        loadShares(shareScope);
        // Ask the host for the profile in the same turn the file opens. Request ids are
        // monotonic, so a reply that belongs to the previous document is ignored instead of
        // painting another file's null rates.
        requestProfile();
        // Come back to where this document was left. The page cannot be computed yet — a page
        // is a screenful, and this document has not been measured — so remember the row and let
        // the measuring effect turn it into a page. The new key is the per-file UI state; the
        // old path-keyed row is read once so an existing session's position is not lost.
        const rowsReader = createParquetRowsReader(info);
        attachRowsReader(rowsReader);
        const session = new ParquetSession(
          {
            rowCount: info.rowCount,
            readRows: (start, end) => rowsReader.readRows(start, end),
          },
          // Not measured yet: the measuring effect fits the session to the viewport. Reading the
          // view's `pageSize` here would put it in this callback's dependencies, and the `open`
          // handler below is re-registered (and re-`init`ed, so the document reloads) whenever
          // this callback changes identity.
          {
            pageSize: MIN_ROWS_PER_PAGE,
            chunkSize: chooseParquetChunkSize(info.metadata, info.rowCount),
            shouldPrefetchChunk: createPrefetchBudget(info.metadata),
          },
        );
        attachSession(session);
        session.restoreToRow(ui?.row ?? loadPersistedRow(payload.path));
        loadedPathRef.current = payload.path;
        if (reload) handler.emit("parquetReloaded");
      } catch (e) {
        if (isCurrent()) {
          setError(e instanceof Error ? e.message : "Failed to load parquet file");
        }
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [
      attachFileInfo,
      attachRowsReader,
      attachSession,
      clearPin,
      clearSelection,
      disposeRowsReader,
      loadShares,
      requestProfile,
      resetPage,
      resetProfileForLoad,
      resetRowFilters,
      resetSearch,
      resetSession,
      restoreRowFilters,
      getRowFilters,
      resetFindMode,
      setActiveColumn,
      setDetailHeight,
      setDetailMediaRatio,
      setDocumentKey,
      setError,
      setFieldFilter,
      setFileInfo,
      setPage,
      setSearchScope,
      setSelectedColumns,
      setShowOnlySelected,
      setSiderWidth,
    ],
  );

  useEffect(
    () => () => {
      // Invalidate an in-flight open so it cannot attach a session after unmount.
      loadGenerationRef.current += 1;
      disposeRowsReader();
    },
    [disposeRowsReader],
  );

  useEffect(() => {
    handler
      .on("open", (payload: ParquetOpenPayload) => {
        const generation = ++loadGenerationRef.current;
        if (payload.path !== lastPathRef.current) {
          // A different document: "open anyway" never carries over to it.
          forcedRef.current = false;
          lastPathRef.current = payload.path;
          loadedPathRef.current = undefined;
        }
        const reload = loadedPathRef.current === payload.path;
        setFileName(payload.fileName ?? "");
        // Only virtual documents are gated: a local file is paged with range requests, so its
        // size is irrelevant; one that arrives inline pays for the whole file at once.
        if (!forcedRef.current && payload.tooLarge) {
          setTooLarge({
            size: payload.size ?? 0,
            name: payload.fileName ?? "",
            ext: payload.ext ?? ".parquet",
          });
          setLoading(false);
          return;
        }
        setTooLarge(null);
        void loadParquet(payload, { generation, reload });
      })
      .emit("init");
  }, [loadParquet]);

  /** The compression the file arrived in. This fork exists to open the ZSTD ones; the surface
   *  used to say nothing about the reason it worked at all. */
  const codecs = useMemo(() => {
    const seen = new Set<string>();
    for (const group of fileInfo?.metadata?.row_groups ?? []) {
      for (const column of group.columns ?? []) {
        const codec = column.meta_data?.codec;
        if (codec) seen.add(String(codec));
      }
    }
    return [...seen];
  }, [fileInfo]);

  /** Library message → the sentence a reader can act on, plus the original for the details. */
  const failure = describeParquetFailure(error);

  /** The host refused to inline an oversized virtual document; ask it to read it anyway. */
  const handleOpenAnyway = useCallback(() => {
    forcedRef.current = true;
    setTooLarge(null);
    setLoading(true);
    handler.emit("openForce");
  }, []);

  return { loading, fileName, tooLarge, failure, codecs, handleOpenAnyway };
}
