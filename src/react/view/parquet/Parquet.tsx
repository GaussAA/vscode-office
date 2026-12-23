import { App, ConfigProvider } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "@vscode/codicons/dist/codicon.css";
import { $t } from "../../i18n/i18nConfig.ts";
import { handler } from "../../util/vscode.ts";
import { useVscodeDarkTheme } from "../../util/vscodeTheme.ts";
import { formatRowRange } from "./parquetAnnounce.ts";
import type { ParquetSearchData, ParquetSearchProgress } from "@/common/parquetSearchTypes";
import { MAX_MEDIA_SAVE_BYTES, type MediaSaveResult } from "@/common/mediaSaveTypes";
import { candidateBytes, type MediaCandidate } from "./parquetMedia.ts";
import { sendMediaSave } from "../../util/mediaSave";
import type { PagingSnapshot } from "./parquetSession.ts";
import type { ParquetFileInfo } from "@/common/parquetReader";
import { parquetAntdTheme } from "./parquetAntdTheme.ts";
import {
  DETAIL_HEIGHT_DEFAULT,
  DETAIL_MEDIA_RATIO_DEFAULT,
  INDEX_COLUMN_WIDTH,
  MIN_ROWS_PER_PAGE,
  SIDER_DEFAULT,
  SIDER_MAX,
  SIDER_MIN,
  clampDetailHeight,
  clampDetailMediaRatio,
  pageSizeForBodyHeight,
} from "./parquetLayout.ts";
import { saveParquetUi } from "./parquetUiState.ts";
import { clearParquetLocalCaches } from "./parquetCacheStorage.ts";
import type { TableRow } from "./parquetCell.tsx";

import ParquetTopBar from "./ParquetTopBar.tsx";
import ParquetPager from "./ParquetPager.tsx";
import ParquetSchema from "./ParquetSchema.tsx";
import ParquetColumnPanel from "./ParquetColumnPanel.tsx";
import ParquetInspector from "./ParquetInspector.tsx";
import ParquetDetailPanel from "./ParquetDetailPanel.tsx";
import ParquetFilterBar from "./ParquetFilterBar.tsx";
import ParquetGuard from "./ParquetGuard.tsx";
import ParquetErrorPane from "./ParquetErrorPane.tsx";
import { useParquetColumnLayout } from "./useParquetColumnLayout.ts";
import { useParquetSiderResize } from "./useParquetSiderResize.ts";
import { useParquetColumnFocus } from "./useParquetColumnFocus.ts";
import { selectParquetPageRows, type ParquetColumnFilter } from "./parquetPageFilter";
import { useParquetRowFilters } from "./useParquetRowFilters.ts";
import { useParquetRowVisibility } from "./useParquetRowVisibility.ts";
import { useParquetPageData } from "./useParquetPageData.ts";
import { useParquetProfile } from "./useParquetProfile.ts";
import { useParquetInspector } from "./useParquetInspector.ts";
import { useParquetSelection } from "./useParquetSelection.ts";
import { useParquetCursorNavigation } from "./useParquetCursorNavigation.ts";
import { useParquetKeyboard } from "./useParquetKeyboard.ts";
import { useParquetFileHandle } from "./useParquetFileHandle.ts";
import { useParquetFileOpen } from "./useParquetFileOpen.ts";

import { useParquetSearch, type ParquetSearchScope } from "./useParquetSearch.ts";
import ParquetTable from "./ParquetTable.tsx";
import { buildParquetColumns } from "./parquetColumns.tsx";
import { ErrorBoundary } from "../../components/ErrorBoundary.tsx";
import "./Parquet.less";

/**
 * Run background work when the page is idle. Prefetching the next chunk is a full data page per
 * column and runs on the same thread as React; let the visible render go first.
 */
/** What the view shows before a session has measured anything. The session owns the real values. */
const UNMEASURED_PAGING: PagingSnapshot = { pageSize: MIN_ROWS_PER_PAGE, totalPages: 1 };

function ParquetViewer({ dark }: { dark: boolean }) {
  const { message } = App.useApp();
  const [fileInfo, setFileInfo] = useState<ParquetFileInfo | null>(null);
  const { inspected, setInspected, clearInspected, inspection, getFullText, copied, copyValue } =
    useParquetInspector(fileInfo);
  /**
   * The value panel. Collapsed, the bottom bar stays one line; expanded, it shows the whole value
   * wrapped over a few lines with its size and a raw/formatted switch. This replaces the native
   * `title` the cells used to carry — a tooltip cannot be selected, wrapped or copied, and
   * DESIGN.md forbids it as the only way to read a value.
   */
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const {
    fileInfoRef,
    sessionRef,
    attachFileInfo,
    attachSession,
    attachRowsReader,
    resetSession,
    disposeRowsReader,
  } = useParquetFileHandle();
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
  const [onlyMatchingRows, setOnlyMatchingRows] = useState(false);
  const [ruleBuilderOpen, setRuleBuilderOpen] = useState(false);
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

  const searchInputRef = useRef<HTMLInputElement | null>(null);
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
    onBeforeOpenProfile: clearInspected,
  });

  const selection = useParquetSelection({ fileInfo, setInspected, dismissProfilePanel });
  const {
    tableRef,
    cursor,
    targetRow,
    setTargetRow,
    rowJump,
    setRowJump,
    announcement,
    selectCell,
    clearSelection,
    clearPendingCursor,
    announcePage,
    announceSearch,
  } = selection;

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

  const toggleSchemaSelection = useCallback(
    (position: number, extend: boolean) => {
      if (extend) {
        const anchor = selectionAnchor.current ?? position;
        const start = Math.min(anchor, position);
        const end = Math.max(anchor, position);
        const range: number[] = [];
        for (let next = start; next <= end; next++) range.push(next);
        changeSelectedColumns([...selectedColumns, ...range]);
        return;
      }
      selectionAnchor.current = position;
      const selected = new Set(selectedColumns);
      if (selected.has(position)) selected.delete(position);
      else selected.add(position);
      changeSelectedColumns([...selected]);
    },
    [changeSelectedColumns, selectedColumns],
  );

  /**
   * A schema click: plain activates and (when the view is filtered) brings the column back;
   * Ctrl/Cmd toggles the selection; Shift extends it from the last anchor. Selection
   * only controls visibility, so it deliberately does not replace the active column.
   */
  const onSchemaColumnClick = useCallback(
    (position: number, event?: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
      if (event?.shiftKey) {
        toggleSchemaSelection(position, true);
        return;
      }
      if (event && (event.ctrlKey || event.metaKey)) {
        toggleSchemaSelection(position, false);
        return;
      }
      selectionAnchor.current = position;
      if (showOnlySelected && !selectedColumns.includes(position)) {
        changeSelectedColumns([...selectedColumns, position]);
      }
      focusColumn(position);
    },
    [changeSelectedColumns, focusColumn, selectedColumns, showOnlySelected, toggleSchemaSelection],
  );

  const goToPage = useCallback(
    (next: number | ((current: number) => number)) => {
      clearSelection();
      setPage(next);
    },
    [clearSelection],
  );

  const {
    rowFilters,
    fileFilter,
    rulesActive,
    rulesReady,
    filteredColumnNames,
    clearRowFilters,
    changeRowFilters: applyRowFilters,
    resetRowFilters,
    restoreRowFilters,
  } = useParquetRowFilters({ fileInfo });

  const rowFiltersRef = useRef<ParquetColumnFilter[]>([]);
  const onlyMatchingRowsRef = useRef(false);
  const queryRef = useRef("");
  const beforeSearchJumpRef = useRef<() => void>(() => {});
  const getRowFilters = useCallback(() => rowFiltersRef.current, []);
  const resetFindMode = useCallback(() => {
    setOnlyMatchingRows(false);
    setRuleBuilderOpen(false);
  }, []);

  // Search may jump only inside its own hit set. If an advanced rule is hiding that row, the
  // callback installed below clears the rules with a visible receipt instead of leaving the
  // target page hidden by an invisible page-local filter.
  const searchGoToPage = useCallback(
    (next: number | ((current: number) => number)) => {
      beforeSearchJumpRef.current();
      goToPage(next);
    },
    [goToPage],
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
  const { query, matchRows, matchedColumns, resetSearch, handleQueryChange } = search;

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

  const { activeRows, filterActive, displayedPage, displayedPageCount, goToDisplayedPage } =
    useParquetRowVisibility({
      page,
      pageSize,
      totalPages,
      goToPage,
      queryRows: search.hasCurrentResult ? matchRows : null,
      onlyMatchingRows,
      rowFilters,
      fileFilter,
      rulesReady,
    });

  const stopOnlyMatchingRows = useCallback(() => {
    if (rowFiltersRef.current.length > 0) clearRowFilters();
    setOnlyMatchingRows(false);
    setRuleBuilderOpen(false);
  }, [clearRowFilters]);

  const changeFindQuery = useCallback(
    (next: string) => {
      handleQueryChange(next);
      // Clearing the query removes the only source of matching rows in simple mode; turn the
      // switch off at the event that caused it instead of leaving an enabled control hiding
      // nothing. With advanced rules present, those rules remain the row filter.
      if (next.trim() === "" && rowFiltersRef.current.length === 0) setOnlyMatchingRows(false);
    },
    [handleQueryChange],
  );

  const toggleOnlyMatchingRows = useCallback(() => {
    if (onlyMatchingRowsRef.current) {
      stopOnlyMatchingRows();
      return;
    }
    if (!queryRef.current.trim() && rowFiltersRef.current.length === 0) return;
    setOnlyMatchingRows(true);
  }, [stopOnlyMatchingRows]);

  const toggleRuleBuilder = useCallback(() => {
    setRuleBuilderOpen((open) => !open);
  }, []);

  const changeRowFilters = useCallback(
    (next: ParquetColumnFilter[]) => {
      applyRowFilters(next);
      clearSelection();
      clearPendingCursor();
      if (next.length > 0) setOnlyMatchingRows(true);
      else if (!queryRef.current.trim()) setOnlyMatchingRows(false);
    },
    [applyRowFilters, clearSelection, clearPendingCursor],
  );

  const startColumnFilter = useCallback((columnName: string) => {
    setRuleBuilderOpen(true);
    setFilterFocus((current) => ({ column: columnName, nonce: current.nonce + 1 }));
  }, []);

  useEffect(() => {
    rowFiltersRef.current = rowFilters;
  }, [rowFilters]);
  useEffect(() => {
    onlyMatchingRowsRef.current = onlyMatchingRows;
  }, [onlyMatchingRows]);
  useEffect(() => {
    queryRef.current = query;
  }, [query]);
  useEffect(() => {
    beforeSearchJumpRef.current = () => {
      if (rowFiltersRef.current.length === 0) return;
      clearRowFilters();
      setOnlyMatchingRows(false);
      setRuleBuilderOpen(false);
      message.info($t("parquet.filterClearedForJump"));
    };
  }, [clearRowFilters, message]);

  // While Only matching rows uses the query, typing/scope changes schedule one debounced
  // whole-file search. Explicit Cancel does not re-arm the timer (its dependencies do not
  // change), so the user can stop a slow scan without an immediate restart.
  const searchLatest = useRef(search);
  useEffect(() => {
    searchLatest.current = search;
  });
  useEffect(() => {
    if (!onlyMatchingRows || rulesActive) return;
    if (!search.query.trim() || search.hasCurrentResult) return;
    const timer = window.setTimeout(() => {
      const current = searchLatest.current;
      if (!current.hasCurrentResult && !current.searching) void current.runSearch();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    onlyMatchingRows,
    rulesActive,
    search.query,
    search.hasCurrentResult,
    searchScope,
    activeColumn,
    visibleColumns,
    fileInfo,
  ]);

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

  const filteredPage = useMemo(
    () => selectParquetPageRows(pageRows, loadedStart, activeRows),
    [pageRows, loadedStart, activeRows],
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

  const { revealCursor } = useParquetCursorNavigation({
    selection,
    fileInfo,
    visiblePageRows,
    rowNumbers,
    loadedPage,
    page,
    setInspected,
    tableWrapRef,
  });
  const { handleTableKeyDown } = useParquetKeyboard({
    selection,
    revealCursor,
    fileInfo,
    visibleColumns,
    visiblePageRows,
    rowNumbers,
    displayedPage,
    displayedPageCount,
    goToDisplayedPage,
    tableBodyHeight,
    tableWrapRef,
    inspected,
    setInspected,
    getFullText,
    copyValue,
  });

  // Hiding a column (Only selected / column selection) must not leave a logical cursor on a
  // cell that no longer exists. Park it on the next rendered column, or clear it if none.
  useEffect(() => {
    const current = selection.cursorRef.current;
    if (!current || visibleColumns.includes(current.col)) return;
    const fallback = visibleColumns.find((column) => column > current.col) ?? visibleColumns.at(-1);
    if (fallback === undefined) clearSelection();
    else revealCursor({ row: current.row, col: fallback });
  }, [clearSelection, revealCursor, selection.cursorRef, visibleColumns]);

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
      clearSelection();
      clearRowFilters();
      setOnlyMatchingRows(false);
      setRuleBuilderOpen(false);
      resetSearch(true);
      resetPage();
      setPage(0);
      // Page 0 may already be the current page; the token forces its rows to load again after
      // `resetPage` cleared them.
      setReloadToken((token) => token + 1);
      setSiderWidth(SIDER_DEFAULT);
      setCacheEpoch((value) => value + 1);
    });
  }, [
    clearPin,
    clearRowFilters,
    clearSelection,
    resetCaches,
    resetPage,
    resetSearch,
    setActiveColumn,
    setSiderWidth,
  ]);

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
      if (onlyMatchingRowsRef.current || rowFiltersRef.current.length > 0) {
        clearRowFilters();
        setOnlyMatchingRows(false);
        setRuleBuilderOpen(false);
        message.info($t("parquet.filterClearedForJump"));
      }
      goToPage(session.rowToPage(row));
      setTargetRow(row);
    },
    [rowJump, clearRowFilters, goToPage, message, setTargetRow, fileInfoRef, sessionRef],
  );

  const rowRange = useMemo(() => {
    if (!fileInfo) return "";
    // An empty file says so once, in the body. Repeating it in the footer made the bottom bar
    // look like a failure message.
    if (fileInfo.rowCount === 0) return "";
    // What is on screen, which during a page load is still the previous page.
    return formatRowRange(loadedStart, pageSize, fileInfo.rowCount);
  }, [fileInfo, loadedStart, pageSize]);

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

  const { loading, fileName, tooLarge, failure, codecs, handleOpenAnyway } = useParquetFileOpen({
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
  });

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
            onlyMatchingRows={onlyMatchingRows}
            onToggleOnlyMatchingRows={toggleOnlyMatchingRows}
            filterRulesOpen={ruleBuilderOpen}
            ruleCount={rowFilters.length}
            onToggleFilterRules={toggleRuleBuilder}
            onQueryChange={changeFindQuery}
          />
          {fileInfo.rowCount > 0 && ruleBuilderOpen && (
            <ParquetFilterBar
              key={`${documentKey ?? "pending"}-${filterFocus.nonce}`}
              columns={fileInfo.columns}
              filters={rowFilters}
              scanning={rulesActive && fileFilter.loading}
              fileCount={
                rulesActive && !fileFilter.loading && !fileFilter.error && fileFilter.requestId > 0
                  ? fileFilter.rows.length
                  : null
              }
              fileCapped={fileFilter.capped}
              fileError={fileFilter.error}
              initialColumn={filterFocus.column || undefined}
              autoFocus={filterFocus.nonce > 0}
              onChange={changeRowFilters}
              onClose={() => setRuleBuilderOpen(false)}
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
                onToggleColumnSelection={toggleSchemaSelection}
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
                filteredEmpty={filterActive && !pageLoading && tableRows.length === 0}
                filteredEmptyText={filterActive ? $t("parquet.filterFileNoMatch") : undefined}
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
