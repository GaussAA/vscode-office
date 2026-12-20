import { App, ConfigProvider } from "antd";
import type { ColumnsType, TableRef } from "antd/es/table";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@vscode/codicons/dist/codicon.css";
import { $t } from "../../i18n/i18nConfig.ts";
import { handler } from "../../util/vscode.ts";
import { useVscodeDarkTheme } from "../../util/vscodeTheme.ts";
import { formatRowRange } from "./parquetAnnounce.ts";
import { arrayBufferFromPayload } from "../../util/loadOfficeContent.ts";
import { openParquetSource } from "../../util/parquetSource.ts";
import type { OfficeOpenMessage } from "@/common/openPayload";
import type { ParquetSearchData, ParquetSearchProgress } from "@/common/parquetSearchTypes";
import { MAX_MEDIA_SAVE_BYTES, type MediaSaveResult } from "@/common/mediaSaveTypes";
import { candidateBytes, type MediaCandidate } from "./parquetMedia.ts";
import { sendMediaSave } from "../../util/mediaSave";
import { ParquetSession, type PagingSnapshot } from "./parquetSession.ts";
import { describeParquetFailure, findOversizedDictionary } from "./parquetError.ts";
import { openParquetFile, type ParquetFileInfo } from "@/common/parquetReader";
import { parquetAntdTheme } from "./parquetAntdTheme.ts";
import {
  DETAIL_HEIGHT_DEFAULT,
  DETAIL_MEDIA_RATIO_DEFAULT,
  INDEX_COLUMN_WIDTH,
  MIN_ROWS_PER_PAGE,
  ROW_HEIGHT,
  SIDER_DEFAULT,
  SIDER_MAX,
  SIDER_MIN,
  clampDetailHeight,
  clampDetailMediaRatio,
  pageSizeForBodyHeight,
} from "./parquetLayout.ts";
import { loadPersistedRow } from "./parquetPersistence.ts";
import { loadParquetUi, saveParquetUi } from "./parquetUiState.ts";
import { chooseParquetChunkSize, createPrefetchBudget } from "./parquetChunking.ts";
import { clearParquetLocalCaches } from "./parquetCacheStorage.ts";
import { type CellCursor, type TableRow } from "./parquetCell.tsx";

import ParquetTopBar from "./ParquetTopBar.tsx";
import ParquetPager from "./ParquetPager.tsx";
import ParquetSchema from "./ParquetSchema.tsx";
import ParquetColumnPanel from "./ParquetColumnPanel.tsx";
import ParquetInspector from "./ParquetInspector.tsx";
import ParquetDetailPanel from "./ParquetDetailPanel.tsx";
import ParquetFilterBar from "./ParquetFilterBar.tsx";
import ParquetGuard from "./ParquetGuard.tsx";
import ParquetErrorPane from "./ParquetErrorPane.tsx";
import { useParquetInspection } from "./useParquetInspection.ts";
import { useParquetColumnLayout } from "./useParquetColumnLayout.ts";
import { useParquetSiderResize } from "./useParquetSiderResize.ts";
import { useParquetColumnFocus } from "./useParquetColumnFocus.ts";
import { createParquetRowsReader, type ParquetRowsReader } from "./parquetWorkerClient.ts";
import {
  filterParquetPage,
  normalizeParquetFilters,
  type ParquetColumnFilter,
} from "./parquetPageFilter";
import { useParquetRowFilters } from "./useParquetRowFilters.ts";
import { useParquetPageData } from "./useParquetPageData.ts";
import { useParquetProfile } from "./useParquetProfile.ts";

import { useParquetSearch, type ParquetSearchScope } from "./useParquetSearch.ts";
import ParquetTable from "./ParquetTable.tsx";
import { buildParquetColumns } from "./parquetColumns.tsx";
import { resolveParquetKey } from "./parquetKeymap.ts";
import { ErrorBoundary } from "../../components/ErrorBoundary.tsx";
import "./Parquet.less";

/**
 * Run background work when the page is idle. Prefetching the next chunk is a full data page per
 * column and runs on the same thread as React; let the visible render go first.
 */
/** What the view shows before a session has measured anything. The session owns the real values. */
const UNMEASURED_PAGING: PagingSnapshot = { pageSize: MIN_ROWS_PER_PAGE, totalPages: 1 };

/** A virtual document arrives as inline base64; a local one as a fetchable path. */
type ParquetOpenPayload = Pick<OfficeOpenMessage, "path" | "buffer" | "bufferBase64"> & {
  fileName?: string;
  ext?: string;
  size?: number;
  documentCacheId?: string;
  mtimeMs?: number;
  tooLarge?: boolean;
  /** Clear parquet-derived caches before this document loads (Clear cache with no view open). */
  clearCache?: boolean;
};
function ParquetViewer({ dark }: { dark: boolean }) {
  const { message } = App.useApp();
  const [fileInfo, setFileInfo] = useState<ParquetFileInfo | null>(null);
  const [rowJump, setRowJump] = useState<number | null>(null);
  const [inspected, setInspected] = useState<{
    row: number;
    column: string;
    value: unknown;
  } | null>(null);
  const inspection = useParquetInspection(inspected, fileInfo?.columns ?? []);
  const getFullText = inspection.fullText;
  /**
   * The value panel. Collapsed, the bottom bar stays one line; expanded, it shows the whole value
   * wrapped over a few lines with its size and a raw/formatted switch. This replaces the native
   * `title` the cells used to carry — a tooltip cannot be selected, wrapped or copied, and
   * DESIGN.md forbids it as the only way to read a value.
   */
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Shown in the error state too: that is the one state where the chrome is gone. */
  const [fileName, setFileName] = useState("");
  /** Set when the host refused to inline an oversized virtual document. */
  const [tooLarge, setTooLarge] = useState<{
    size: number;
    name: string;
    ext: string;
  } | null>(null);
  /** True once the user answered "open anyway": the retry must not be gated again. */
  const forcedRef = useRef(false);
  const lastPathRef = useRef<string | undefined>(undefined);
  /** Keyboard cursor into the grid; null until an arrow key (or a click) lands somewhere. */
  const [cursor, setCursor] = useState<CellCursor | null>(null);
  /** Owns the page cache, cancellation and the page<->row arithmetic. */
  const sessionRef = useRef<ParquetSession | null>(null);
  /** Worker-backed row decoder for the open file; falls back to the main thread on failure. */
  const rowsReaderRef = useRef<ParquetRowsReader | null>(null);
  const { siderWidth, setSiderWidth, beginResize, moveResize, endResize } = useParquetSiderResize();
  /** Detail panel height fraction (of 100vh) and media-pane share inside its left/right split. */
  const [detailHeight, setDetailHeight] = useState(DETAIL_HEIGHT_DEFAULT);
  const [detailMediaRatio, setDetailMediaRatio] = useState(DETAIL_MEDIA_RATIO_DEFAULT);
  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  /**
   * The one mirror of the session's page size and page count, so renders can read them. It only
   * ever holds `session.paging` (or the unmeasured placeholder); nothing here computes a page
   * number or a page count, and nothing but the measuring effect writes it.
   */
  const [paging, setPaging] = useState<PagingSnapshot>(UNMEASURED_PAGING);
  const { pageSize, totalPages } = paging;
  const [tableBodyHeight, setTableBodyHeight] = useState(320);
  const [tableBodyWidth, setTableBodyWidth] = useState(0);
  /** Bumped when the page size changes, so the page loader runs against the new slicing. */
  const [reloadToken, setReloadToken] = useState(0);
  const [filterFocus, setFilterFocus] = useState<{ column: string; nonce: number }>({
    column: "",
    nonce: 0,
  });
  /** Stable per-document UI key. The row/width/filter restore is keyed by this, not the path. */
  const [documentKey, setDocumentKey] = useState<string | undefined>(undefined);
  const [fieldFilter, setFieldFilter] = useState("");
  const [searchScope, setSearchScope] = useState<ParquetSearchScope>("all");
  /** Positions checked in the schema rail; the "only these" switch uses this set. */
  const [selectedColumns, setSelectedColumns] = useState<number[]>([]);
  const [showOnlySelected, setShowOnlySelected] = useState(false);
  /** Bumped by Clear cache so the width hook drops edits made before the clear. */
  const [cacheEpoch, setCacheEpoch] = useState(0);

  const visibleColumns = useMemo(() => {
    const all = fileInfo ? fileInfo.columns.map((_column, position) => position) : [];
    if (!showOnlySelected || selectedColumns.length === 0) return all;
    const selected = new Set(selectedColumns);
    return all.filter((position) => selected.has(position));
  }, [fileInfo, selectedColumns, showOnlySelected]);

  const {
    layout: columnLayout,
    setColumnWidth,
    resetColumnWidth,
  } = useParquetColumnLayout(
    fileInfo?.columns ?? [],
    tableBodyWidth,
    documentKey,
    cacheEpoch,
    visibleColumns,
  );

  const changeFieldFilter = useCallback(
    (value: string) => {
      setFieldFilter(value);
      if (documentKey) saveParquetUi(documentKey, { fieldFilter: value });
    },
    [documentKey],
  );

  const changeDetailHeight = useCallback(
    (ratio: number) => {
      const next = clampDetailHeight(ratio);
      setDetailHeight(next);
      if (documentKey) saveParquetUi(documentKey, { detailHeight: next });
    },
    [documentKey],
  );

  const changeDetailMediaRatio = useCallback(
    (ratio: number) => {
      const next = clampDetailMediaRatio(ratio);
      setDetailMediaRatio(next);
      if (documentKey) saveParquetUi(documentKey, { detailMediaRatio: next });
    },
    [documentKey],
  );

  const changeSearchScope = useCallback(
    (value: ParquetSearchScope) => {
      setSearchScope(value);
      if (documentKey) saveParquetUi(documentKey, { searchScope: value });
    },
    [documentKey],
  );

  const changeSelectedColumns = useCallback(
    (next: number[]) => {
      const valid = [...new Set(next)]
        .filter(
          (position) =>
            Number.isInteger(position) &&
            position >= 0 &&
            position < (fileInfo?.columns.length ?? 0),
        )
        .sort((left, right) => left - right);
      setSelectedColumns(valid);
      if (valid.length === 0 && showOnlySelected) {
        setShowOnlySelected(false);
        if (documentKey) saveParquetUi(documentKey, { showOnlySelected: false });
      }
      if (documentKey) saveParquetUi(documentKey, { selectedColumns: valid });
    },
    [documentKey, fileInfo, showOnlySelected],
  );

  const changeShowOnlySelected = useCallback(
    (next: boolean) => {
      if (next && selectedColumns.length === 0) return;
      setShowOnlySelected(next);
      if (documentKey) saveParquetUi(documentKey, { showOnlySelected: next });
    },
    [documentKey, selectedColumns.length],
  );

  /** The virtual table owns scrolling; cursor moves and row jumps go through its ref. */
  const tableRef = useRef<TableRef>(null);
  /** Pending focus retry while the virtual list renders the cursor's row. */
  const focusTimer = useRef(0);
  const cursorRef = useRef<CellCursor | null>(null);
  /** Where the cursor should land once a page turned by keyboard has loaded. */
  const pendingCursor = useRef<{ where: "first" | "last"; col: number } | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  /** Absolute row the footer jump aimed at, highlighted until the next navigation. */
  const [targetRow, setTargetRow] = useState<number | null>(null);
  const fileInfoRef = useRef<ParquetFileInfo | null>(null);
  const clearInspectedForProfile = useCallback(() => setInspected(null), []);
  const {
    profile,
    profilePanel,
    columnScan,
    shares,
    structuredScan,
    scanLoading,
    scanError,
    resetProfileForLoad,
    loadShares,
    requestProfile,
    resetCaches,
    dismissProfilePanel,
    closeProfilePanel,
    openProfilePanel,
    startScan,
    scanStructured,
  } = useParquetProfile({
    fileInfoRef,
    onBeforeOpenProfile: clearInspectedForProfile,
  });

  const { activeColumn, setActiveColumn, focusColumn, pinnedColumn, pinSide, clearPin } =
    useParquetColumnFocus({
      tableRef,
      tableWrapRef,
      columnWidths: columnLayout.widths,
      visibleColumns,
      indexWidth: INDEX_COLUMN_WIDTH,
    });

  // A column that leaves the rendered set cannot stay the search scope or the pin.
  useEffect(() => {
    if (activeColumn !== null && !visibleColumns.includes(activeColumn)) {
      setActiveColumn(null);
      clearPin();
    }
  }, [activeColumn, clearPin, setActiveColumn, visibleColumns]);

  const selectionAnchor = useRef<number | null>(null);

  /**
   * A schema click: plain activates and (when the view is filtered) brings the column back;
   * Ctrl/Cmd toggles the selection; Shift extends it from the last plain click. Selection
   * only controls visibility, so it deliberately does not replace the active column.
   */
  const onSchemaColumnClick = useCallback(
    (position: number, event?: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
      if (event?.shiftKey) {
        const anchor = selectionAnchor.current ?? position;
        const start = Math.min(anchor, position);
        const end = Math.max(anchor, position);
        const range: number[] = [];
        for (let next = start; next <= end; next++) range.push(next);
        changeSelectedColumns([...selectedColumns, ...range]);
        return;
      }
      if (event && (event.ctrlKey || event.metaKey)) {
        const selected = new Set(selectedColumns);
        if (selected.has(position)) selected.delete(position);
        else selected.add(position);
        changeSelectedColumns([...selected]);
        return;
      }
      selectionAnchor.current = position;
      if (showOnlySelected && !selectedColumns.includes(position)) {
        changeSelectedColumns([...selectedColumns, position]);
      }
      focusColumn(position);
    },
    [changeSelectedColumns, focusColumn, selectedColumns, showOnlySelected],
  );

  // Keep the cursor in a ref as well as state: several keydowns can arrive before React
  // re-renders, and each one must move from the position the previous one reached.
  const selectCell = useCallback(
    (next: CellCursor | null) => {
      cursorRef.current = next;
      setCursor(next);
      // Selecting a cell opens the value panel in the same dock the profile panel uses; close
      // the profile here rather than in an effect, so the update has an event behind it.
      dismissProfilePanel();
    },
    [dismissProfilePanel],
  );

  // Every page change drops the inspector, the cursor and the jump highlight: they all
  // point at rows on the old page. `jumpToRow` re-sets the highlight right after this.
  /**
   * What a screen reader hears about navigation and search.
   *
   * One region, latest event wins: selection is announced by the inspector (it owns the
   * debounced per-cell message), and this one carries the two answers the reader cannot
   * otherwise get — which page arrived, and whether a search found anything.
   */
  const [announcement, setAnnouncement] = useState("");

  const announcePage = useCallback(
    (start: number, loaded: number) => {
      const total = fileInfoRef.current?.rowCount ?? 0;
      setAnnouncement(formatRowRange(start, loaded, total));
    },
    [fileInfoRef],
  );

  const announceSearch = useCallback((matches: number) => {
    setAnnouncement(
      matches === 1
        ? $t("parquet.matchCountOne", { count: 1 })
        : $t("parquet.matchCountMany", { count: matches }),
    );
  }, []);

  const goToPage = useCallback(
    (next: number | ((current: number) => number)) => {
      setInspected(null);
      selectCell(null);
      setTargetRow(null);
      setPage(next);
    },
    [selectCell],
  );

  const {
    rowFilters,
    filterScope,
    fileFilter,
    fileFilterActive,
    displayedPage,
    displayedPageCount,
    filteredColumnNames,
    clearRowFilters,
    changeRowFilters: applyRowFilters,
    changeFilterScope,
    resetRowFilters,
    restoreRowFilters,
    goToDisplayedPage,
  } = useParquetRowFilters({
    fileInfo,
    documentKey,
    page,
    pageSize,
    totalPages,
    goToPage,
  });

  const changeRowFilters = useCallback(
    (next: ParquetColumnFilter[]) => {
      applyRowFilters(next);
      setInspected(null);
      selectCell(null);
      pendingCursor.current = null;
      setTargetRow(null);
    },
    [applyRowFilters, selectCell],
  );

  const startColumnFilter = useCallback((columnName: string) => {
    setFilterFocus((current) => ({ column: columnName, nonce: current.nonce + 1 }));
  }, []);

  // Search jumps and explicit row jumps must land on the requested file row, so they clear
  // the page-local filter; ordinary page turns keep it (ADR-0040).
  const searchGoToPage = useCallback(
    (next: number | ((current: number) => number)) => {
      clearRowFilters();
      goToPage(next);
    },
    [clearRowFilters, goToPage],
  );

  const requestSearch = useCallback(
    (request: { requestId: number; query: string; columns?: number[] }) => {
      handler.emit("parquetSearch", request);
    },
    [],
  );

  const cancelHostSearch = useCallback((requestId: number) => {
    handler.emit("parquetSearchCancel", { requestId });
  }, []);

  const saveMedia = useCallback(
    async (candidate: MediaCandidate, fileName: string) => {
      try {
        if (candidate.byteLength > MAX_MEDIA_SAVE_BYTES) {
          message.error(
            $t("parquet.mediaTooLarge", {
              max: String(MAX_MEDIA_SAVE_BYTES / 1024 / 1024),
            }),
          );
          return;
        }
        const bytes = candidateBytes(candidate);
        if (!bytes) throw new Error("Invalid media data");
        const result = await sendMediaSave(handler, bytes, fileName);
        if (result === "too-large") {
          message.error(
            $t("parquet.mediaTooLarge", {
              max: String(MAX_MEDIA_SAVE_BYTES / 1024 / 1024),
            }),
          );
        }
      } catch (cause) {
        message.error(
          $t("parquet.mediaSaveFailed", {
            error: cause instanceof Error ? cause.message : String(cause),
          }),
        );
      }
    },
    [message],
  );

  useEffect(() => {
    handler.on("mediaSaveResult", (payload: MediaSaveResult | undefined) => {
      if (!payload) return;
      if (payload.cancelled) return;
      if (payload.saved) {
        message.success($t("parquet.mediaSaved", { path: payload.path ?? "" }));
      } else {
        message.error($t("parquet.mediaSaveFailed", { error: payload.error ?? "Unknown error" }));
      }
    });
  }, [message]);

  const search = useParquetSearch({
    onSearched: announceSearch,
    fileInfoRef,
    sessionRef,
    page,
    goToPage: searchGoToPage,
    focusColumn,
    onError: setError,
    scope: searchScope,
    activeColumn,
    visibleColumns,
    requestSearch,
    cancelHostSearch,
  });
  const { query, matchRows, matchedColumns, resetSearch } = search;

  const hiddenMatchedColumns = useMemo(() => {
    const visible = new Set(visibleColumns);
    return [...matchedColumns].filter((position) => !visible.has(position));
  }, [matchedColumns, visibleColumns]);

  // A scope is a search parameter: switching it invalidates the visible hits rather than
  // leaving a result set that claims a scope it was not produced with.
  const previousScope = useRef(searchScope);
  useEffect(() => {
    if (previousScope.current === searchScope) return;
    previousScope.current = searchScope;
    resetSearch();
  }, [resetSearch, searchScope]);

  const previousActive = useRef(activeColumn);
  useEffect(() => {
    if (searchScope === "active" && previousActive.current !== activeColumn) {
      resetSearch();
    }
    previousActive.current = activeColumn;
  }, [activeColumn, resetSearch, searchScope]);

  const searchHandlers = useRef<{
    progress: (payload: ParquetSearchProgress) => void;
    data: (payload: ParquetSearchData) => void;
  } | null>(null);
  useEffect(() => {
    searchHandlers.current = {
      progress: search.handleSearchProgress,
      data: search.handleSearchData,
    };
  });

  useEffect(() => {
    handler.on("parquetSearchProgress", (payload: ParquetSearchProgress | undefined) => {
      if (payload) searchHandlers.current?.progress(payload);
    });
    handler.on("parquetSearchData", (payload: ParquetSearchData | undefined) => {
      if (payload) searchHandlers.current?.data(payload);
    });
  }, []);

  const { pageRows, loadedPage, loadedStart, pageLoading, resetPageData } = useParquetPageData({
    sessionRef,
    fileInfo,
    page,
    reloadToken,
    onPageLoaded: announcePage,
    onError: setError,
  });

  const resetPage = useCallback(() => {
    resetPageData();
    setPaging(UNMEASURED_PAGING);
  }, [resetPageData]);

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

  const filteredPage = useMemo(
    () => filterParquetPage(pageRows, fileInfo?.columns ?? [], rowFilters),
    [pageRows, fileInfo, rowFilters],
  );
  const visiblePageRows = filteredPage.rows;
  const rowNumbers = useMemo(
    () => filteredPage.indexes.map((index) => loadedStart + index),
    [filteredPage.indexes, loadedStart],
  );
  const tableRows = useMemo<TableRow[]>(() => {
    return visiblePageRows.map((row, index) => ({
      ...row,
      key: `${page}-${rowNumbers[index]}`,
    }));
  }, [visiblePageRows, rowNumbers, page]);

  const loadParquet = useCallback(
    async (payload: ParquetOpenPayload) => {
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
      fileInfoRef.current = null;
      sessionRef.current?.reset();
      sessionRef.current = null;
      rowsReaderRef.current?.dispose();
      rowsReaderRef.current = null;
      resetPage();
      setInspected(null);
      selectCell(null);
      setActiveColumn(null);
      clearPin();
      setTargetRow(null);
      resetSearch(true);
      // Clear the UI scope before resetting the page, otherwise the reset would be persisted
      // against the document we are leaving.
      setDocumentKey(undefined);
      setFieldFilter("");
      resetRowFilters();
      setFilterFocus({ column: "", nonce: 0 });
      setPage(0);
      setDetailHeight(DETAIL_HEIGHT_DEFAULT);
      setDetailMediaRatio(DETAIL_MEDIA_RATIO_DEFAULT);
      try {
        // Files arrive either as an inline base64 payload (virtual documents) or as a
        // fetchable URI. For URIs we probe Range support so hyparquet pulls only the
        // footer and the pages it needs, instead of the whole file.
        const info =
          payload.bufferBase64 || payload.buffer?.length
            ? await openParquetFile(arrayBufferFromPayload(payload))
            : await openParquetFile((await openParquetSource(payload.path ?? "")).file);
        const oversized = findOversizedDictionary(info.metadata);
        if (oversized) {
          const mib = Math.round(oversized.bytes / 1024 / 1024);
          throw new Error(
            `invalid zstd data: column "${oversized.column}" has a ${mib} MiB dictionary page; rewrite with row_group_size=1000`,
          );
        }
        fileInfoRef.current = info;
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
            ui?.rowFilters,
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
        rowsReaderRef.current = rowsReader;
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
        sessionRef.current = session;
        session.restoreToRow(ui?.row ?? loadPersistedRow(payload.path));
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load parquet file");
      } finally {
        setLoading(false);
      }
    },
    [
      clearPin,
      loadShares,
      requestProfile,
      resetProfileForLoad,
      resetPage,
      resetRowFilters,
      resetSearch,
      restoreRowFilters,
      selectCell,
      setActiveColumn,
      setSiderWidth,
    ],
  );

  useEffect(
    () => () => {
      rowsReaderRef.current?.dispose();
      rowsReaderRef.current = null;
    },
    [],
  );

  // Resize observer: measure the table body and update page size
  useEffect(() => {
    const element = tableWrapRef.current;
    if (!element || !fileInfo) return;
    const update = () => {
      const header = element.querySelector<HTMLElement>(".ant-table-header");
      const headerHeight = header?.offsetHeight ?? 38;
      const bodyHeight = Math.max(80, Math.round(element.clientHeight - headerHeight));
      setTableBodyHeight(bodyHeight);
      setTableBodyWidth(element.clientWidth);
      // A page is one screenful: the pager's row range should describe the rows you can see.
      const session = sessionRef.current;
      if (!session) return;
      // The session decides whether this is a change, and which page keeps the reader where they
      // were (the restore row on the first sizing, the row on screen afterwards). The view only
      // mirrors the result; it never compares against its own copy of the size.
      const nextPage = session.fitPageSize(pageSizeForBodyHeight(bodyHeight));
      if (nextPage !== null) {
        setPage(nextPage);
        setReloadToken((token) => token + 1);
      }
      // Same object while the size is unchanged, so this only re-renders on a real change.
      setPaging(session.paging);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [fileInfo, sessionRef, siderWidth, tableWrapRef]);

  // Persistence effect: save the current row position
  useEffect(() => {
    // Nothing to remember before the first page has actually arrived — and while a restore is
    // still pending, the page-0 load that wins the race must not write over the stored row.
    const session = sessionRef.current;
    if (!documentKey || !fileInfo || pageRows.length === 0 || !session) return;
    if (session.isRestorePending) return;
    saveParquetUi(documentKey, { row: loadedStart });
  }, [documentKey, fileInfo, loadedStart, pageRows.length, sessionRef]);

  useEffect(() => {
    const onFind = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "f") return;
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    };
    window.addEventListener("keydown", onFind);
    return () => window.removeEventListener("keydown", onFind);
  }, []);

  // Clear cache from the host: forget every disk-derived answer and go back to a clean top of
  // the file. The profile stays — it is footer metadata, not a cache, and re-asking would only
  // blank the rail until the reply.
  useEffect(() => {
    handler.on("clearParquetCache", () => {
      clearParquetLocalCaches();
      resetCaches();
      setFieldFilter("");
      setSearchScope("all");
      setSelectedColumns([]);
      setShowOnlySelected(false);
      setActiveColumn(null);
      clearPin();
      setInspected(null);
      selectCell(null);
      setTargetRow(null);
      resetSearch(true);
      resetPage();
      setPage(0);
      // Page 0 may already be the current page; the token forces its rows to load again after
      // `resetPage` cleared them.
      setReloadToken((token) => token + 1);
      setSiderWidth(SIDER_DEFAULT);
      setCacheEpoch((value) => value + 1);
    });
  }, [clearPin, resetCaches, resetPage, resetSearch, selectCell, setActiveColumn, setSiderWidth]);

  const jumpToRow = useCallback(
    (warnWhenEmpty = true) => {
      const info = fileInfoRef.current;
      if (!info) return;
      if (info.rowCount === 0) {
        if (warnWhenEmpty) message.warning($t("parquet.invalidRow"));
        return;
      }
      // Fail loud on an explicit Enter/Go; a blur with an empty box is just a no-op.
      if (rowJump == null) {
        if (warnWhenEmpty) message.warning($t("parquet.invalidRow"));
        return;
      }
      const row = Math.max(0, Math.min(info.rowCount - 1, Math.round(rowJump) - 1));
      const session = sessionRef.current;
      if (!session) return;
      clearRowFilters();
      goToPage(session.rowToPage(row));
      setTargetRow(row);
    },
    [rowJump, clearRowFilters, goToPage, message],
  );

  // Bring the jumped-to row into view once its page has rendered; without this the right page
  // loads but the target row can sit below the fold and the user hunts for it. With a virtual
  // table the row may not be in the DOM at all, so the scroller is asked instead of the DOM.
  useEffect(() => {
    if (targetRow == null) return;
    const index = rowNumbers.indexOf(targetRow);
    if (index < 0) return;
    tableRef.current?.scrollTo({ index });
  }, [targetRow, page, rowNumbers]);

  const rowRange = useMemo(() => {
    if (!fileInfo) return "";
    // An empty file says so once, in the body. Repeating it in the footer made the bottom bar
    // look like a failure message.
    if (fileInfo.rowCount === 0) return "";
    // What is on screen, which during a page load is still the previous page.
    return formatRowRange(loadedStart, pageSize, fileInfo.rowCount);
  }, [fileInfo, loadedStart, pageSize]);

  /**
   * Move the cursor *and* show the cell in the bottom bar. A focus ring the inspector disagrees
   * with is worse than no ring at all, and two of the cursor's entry points (the first arrow of a
   * cold start, and the row restored after a keyboard page turn) used to skip the inspector.
   */
  const revealCursor = useCallback(
    (next: CellCursor | null) => {
      selectCell(next);
      if (!next) return;
      const column = fileInfo?.columns[next.col];
      const row = visiblePageRows[next.row];
      const absolute = rowNumbers[next.row];
      if (!column || !row || absolute === undefined) return;
      setInspected({
        row: absolute,
        column: column.name,
        value: row[column.name],
      });
    },
    [selectCell, fileInfo, visiblePageRows, rowNumbers],
  );

  /**
   * Grid keyboard cursor: arrows move, Home/End jump to first/last column, Enter inspects,
   * Escape dismisses. The cells themselves are spans, so without this the table is
   * mouse-only — the JSONL viewer ships a full keyboard model and the grid should too.
   */
  const handleTableKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (!fileInfo) return;
      // React.KeyboardEvent.target is EventTarget; in DOM it's always an Element
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable) {
        return;
      }
      const pageCount = displayedPageCount;
      const visibleRows = Math.max(1, Math.floor(tableBodyHeight / ROW_HEIGHT));
      const action = resolveParquetKey({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        cursor: cursorRef.current,
        rows: rowNumbers.length,
        cols: fileInfo.columns.length,
        page: displayedPage,
        pageCount,
        visibleRows,
        hasCopy: Boolean(inspected),
      });
      switch (action.type) {
        case "escape":
          selectCell(null);
          setInspected(null);
          tableWrapRef.current?.focus();
          return;
        case "inspect": {
          const current = cursorRef.current;
          const column = current ? fileInfo.columns[current.col] : undefined;
          const row = current ? visiblePageRows[current.row] : undefined;
          const absolute = current ? rowNumbers[current.row] : undefined;
          if (current && row && column && absolute !== undefined) {
            setInspected({
              row: absolute,
              column: column.name,
              value: row[column.name],
            });
          }
          return;
        }
        case "copy":
          event.preventDefault();
          copyValue(getFullText());
          return;
        case "turn": {
          event.preventDefault();
          if (action.page === displayedPage) return;
          pendingCursor.current = { where: action.where, col: cursorRef.current?.col ?? 0 };
          goToDisplayedPage(action.page);
          return;
        }
        case "reveal": {
          event.preventDefault();
          revealCursor({ row: action.row, col: action.col });
          const isMove = [
            "ArrowDown",
            "ArrowUp",
            "ArrowLeft",
            "ArrowRight",
            "Home",
            "End",
          ].includes(event.key);
          const nextColumn = fileInfo.columns[action.col];
          const nextRow = visiblePageRows[action.row];
          const absolute = rowNumbers[action.row];
          if (isMove && nextColumn && nextRow && absolute !== undefined) {
            setInspected({
              row: absolute,
              column: nextColumn.name,
              value: nextRow[nextColumn.name],
            });
          }
          return;
        }
        case "none":
          return;
      }
    },
    [
      fileInfo,
      displayedPage,
      displayedPageCount,
      rowNumbers,
      visiblePageRows,
      selectCell,
      goToDisplayedPage,
      tableBodyHeight,
      revealCursor,
      copyValue,
      inspected,
      getFullText,
    ],
  );

  // A page turned from the keyboard has to put the cursor back: `goToPage` clears it, and the
  // row it should land on ("last" = the previous page's final row) is only known once the new
  // page's rows have arrived.
  useEffect(() => {
    const pending = pendingCursor.current;
    // Both halves have to agree before the cursor is restored: applying it against the previous
    // page's rows is what put "row 1" next to a value from row 251.
    if (!pending || rowNumbers.length === 0 || loadedPage !== page) return;
    pendingCursor.current = null;
    revealCursor({ row: pending.where === "first" ? 0 : rowNumbers.length - 1, col: pending.col });
  }, [rowNumbers, loadedPage, page, revealCursor]);

  // Move real focus with the cursor. A focusable cell is what makes the roving tabindex
  // work for assistive tech; the scroll keeps the focused cell in view. A virtual table may not
  // have rendered the cell yet, so scroll the row into the window and retry the focus for a few
  // frames instead of assuming it exists.
  useEffect(() => {
    if (!cursor) return;
    tableRef.current?.scrollTo({ index: cursor.row });
    const attempt = (tries: number): void => {
      const cell = tableWrapRef.current?.querySelector<HTMLElement>(
        `[data-cell="${cursor.row}:${cursor.col}"]`,
      );
      if (!cell && tries > 0) {
        focusTimer.current = window.setTimeout(() => attempt(tries - 1), 16);
        return;
      }
      cell?.focus({ preventScroll: true });
      cell?.scrollIntoView({ block: "nearest", inline: "nearest" });
    };
    attempt(3);
    return () => window.clearTimeout(focusTimer.current);
  }, [cursor, rowNumbers]);

  const tableColumns = useMemo<ColumnsType<TableRow>>(
    () =>
      // oxlint-disable-next-line react/refs -- selectCell is only called by cell handlers; its ref keeps rapid key repeats in sync.
      buildParquetColumns({
        fileInfo,
        rowNumbers,
        query,
        activeColumn,
        matchedColumns,
        filteredColumns: filteredColumnNames,
        pinnedColumn,
        pinSide,
        visibleColumns,
        columnLayout,
        onSelectCell: (cell) => selectCell(cell),
        onActivateColumn: (position) => setActiveColumn(position),
        onInspect: (selection) => setInspected(selection),
        onResizeColumn: (name, width) => setColumnWidth(name, width),
        onResetColumn: (name) => resetColumnWidth(name),
        onStartFilter: startColumnFilter,
      }),
    [
      fileInfo,
      rowNumbers,
      query,
      selectCell,
      activeColumn,
      matchedColumns,
      filteredColumnNames,
      pinnedColumn,
      pinSide,
      visibleColumns,
      columnLayout,
      setActiveColumn,
      setInspected,
      setColumnWidth,
      resetColumnWidth,
      startColumnFilter,
    ],
  );

  useEffect(() => {
    handler
      .on("open", (payload: ParquetOpenPayload) => {
        if (payload.path !== lastPathRef.current) {
          // A different document: "open anyway" never carries over to it.
          forcedRef.current = false;
          lastPathRef.current = payload.path;
        }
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
        void loadParquet(payload);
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

  return (
    <div className={`parquet-viewer${dark ? "" : " parquet-viewer--light"}`}>
      {/* Navigation and search have no other way out for a screen reader: the pager updates a
          label that nothing speaks, and a finished search only changes a number in the bar.
          Latest event wins in one region — a region per surface would interrupt itself. */}
      <span
        className="parquet-viewer__sr-only parquet-viewer__announce"
        role="status"
        aria-live="polite"
      >
        {announcement}
      </span>
      {tooLarge && !loading && (
        <ParquetGuard
          tooLarge={tooLarge}
          onOpenAnyway={handleOpenAnyway}
          onRevealFile={() => handler.emit("revealFile")}
        />
      )}
      {loading && (
        <div className="parquet-viewer__overlay">
          <span className="codicon codicon-loading codicon-modifier-spin" />
          <span>{$t("parquet.loading")}</span>
        </div>
      )}
      {failure ? (
        <ParquetErrorPane
          failure={failure}
          fileName={fileName}
          copied={copied}
          onCopy={copyValue}
          onRevealFile={() => handler.emit("revealFile")}
          onRetry={() => handler.emit("init")}
        />
      ) : fileInfo ? (
        <>
          <ParquetTopBar
            search={search}
            searchInputRef={searchInputRef}
            fileInfo={fileInfo}
            codecs={codecs}
            scope={searchScope}
            onScopeChange={changeSearchScope}
            activeColumnName={
              activeColumn !== null ? fileInfo.columns[activeColumn]?.name : undefined
            }
            visibleColumnCount={visibleColumns.length}
            hiddenHitCount={hiddenMatchedColumns.length}
            onRevealHiddenHits={() =>
              changeSelectedColumns([...selectedColumns, ...hiddenMatchedColumns])
            }
          />
          {fileInfo.rowCount > 0 && (
            <ParquetFilterBar
              key={`${documentKey ?? "pending"}-${filterFocus.nonce}`}
              columns={fileInfo.columns}
              filters={rowFilters}
              scope={filterScope}
              scanning={fileFilterActive && fileFilter.loading}
              fileCount={
                fileFilterActive &&
                !fileFilter.loading &&
                !fileFilter.error &&
                fileFilter.requestId > 0
                  ? fileFilter.rows.length
                  : null
              }
              fileCapped={fileFilter.capped}
              fileError={fileFilter.error}
              initialColumn={filterFocus.column || undefined}
              autoFocus={filterFocus.nonce > 0}
              shownRows={visiblePageRows.length}
              totalRows={pageRows.length}
              onChange={changeRowFilters}
              onScopeChange={(next) => {
                changeFilterScope(next);
                setInspected(null);
                selectCell(null);
                setTargetRow(null);
              }}
            />
          )}
          <div className="parquet-viewer__content">
            <div className="parquet-viewer__body">
              <ParquetSchema
                key={documentKey ?? "pending"}
                columns={fileInfo.columns}
                activeColumn={activeColumn}
                siderWidth={siderWidth}
                profile={profile}
                shares={shares}
                structuredScan={structuredScan}
                fieldFilter={fieldFilter}
                onFieldFilterChange={changeFieldFilter}
                selectedColumns={new Set(selectedColumns)}
                showOnlySelected={showOnlySelected}
                onShowOnlySelected={changeShowOnlySelected}
                onClearSelection={() => changeSelectedColumns([])}
                onScanStructured={scanStructured}
                onFocusColumn={onSchemaColumnClick}
                onInspectColumn={openProfilePanel}
              />
              <div
                className="parquet-viewer__resizer"
                role="separator"
                aria-orientation="vertical"
                aria-label={$t("parquet.resizeSidebar")}
                aria-valuemin={SIDER_MIN}
                aria-valuemax={SIDER_MAX}
                aria-valuenow={siderWidth}
                tabIndex={0}
                onPointerDown={beginResize}
                onPointerMove={moveResize}
                onPointerUp={endResize}
                onPointerCancel={endResize}
                onLostPointerCapture={endResize}
                onDoubleClick={() => setSiderWidth(SIDER_DEFAULT)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                    event.preventDefault();
                    const delta = event.key === "ArrowRight" ? 16 : -16;
                    setSiderWidth((width) => width + delta);
                  } else if (event.key === "Home") {
                    event.preventDefault();
                    setSiderWidth(SIDER_MIN);
                  } else if (event.key === "End") {
                    event.preventDefault();
                    setSiderWidth(SIDER_MAX);
                  }
                }}
              />
              <ParquetTable
                tableRef={tableRef}
                tableWrapRef={tableWrapRef}
                fileName={fileName}
                fileInfo={fileInfo}
                cursor={cursor}
                pageSize={pageSize}
                loadedStart={loadedStart}
                rowNumbers={rowNumbers}
                filteredEmpty={
                  rowFilters.length > 0 &&
                  !pageLoading &&
                  !(fileFilterActive && fileFilter.loading) &&
                  tableRows.length === 0
                }
                filteredEmptyText={fileFilterActive ? $t("parquet.filterFileNoMatch") : undefined}
                tableBodyHeight={tableBodyHeight}
                tableRows={tableRows}
                tableColumns={tableColumns}
                matchRows={matchRows}
                targetRow={targetRow}
                visibleColumnCount={visibleColumns.length}
                columnLayout={columnLayout}
                onKeyDown={handleTableKeyDown}
              />
            </div>
            <ParquetDetailPanel
              inspected={inspected}
              inspection={inspection}
              onCopy={copyValue}
              onClose={() => {
                inspection.collapse();
                tableWrapRef.current?.focus();
              }}
              onSaveMedia={saveMedia}
              detailHeight={detailHeight}
              onDetailHeightChange={changeDetailHeight}
              mediaRatio={detailMediaRatio}
              onMediaRatioChange={changeDetailMediaRatio}
            />
          </div>
          <footer className="parquet-viewer__bottombar">
            {profilePanel && (
              <ParquetColumnPanel
                column={profilePanel.column}
                stats={profile?.columns.find(
                  (candidate) => candidate.name === profilePanel.column.name,
                )}
                scan={columnScan}
                loading={scanLoading}
                error={scanError}
                onScan={() => startScan(profilePanel.column)}
                onClose={closeProfilePanel}
              />
            )}
            <ParquetInspector
              inspected={inspected}
              inspection={inspection}
              hasRows={fileInfo.rowCount > 0}
              copied={copied}
              onCopy={copyValue}
              onClear={() => {
                inspection.collapse();
                setInspected(null);
                tableWrapRef.current?.focus();
              }}
            />
            <ParquetPager
              fileInfo={fileInfo}
              page={displayedPage}
              totalPages={displayedPageCount}
              rowRange={rowRange}
              pageLoading={pageLoading}
              rowJump={rowJump}
              onRowJump={setRowJump}
              onJump={() => jumpToRow()}
              onGoToPage={goToDisplayedPage}
            />
          </footer>
        </>
      ) : null}
    </div>
  );
}

export default function Parquet() {
  const dark = useVscodeDarkTheme();
  const antTheme = useMemo(() => parquetAntdTheme(dark), [dark]);
  return (
    <ErrorBoundary>
      <ConfigProvider theme={antTheme}>
        <App className="parquet-app">
          <ParquetViewer dark={dark} />
        </App>
      </ConfigProvider>
    </ErrorBoundary>
  );
}
