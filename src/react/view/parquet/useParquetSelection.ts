import type { TableRef } from "antd/es/table";
import { useCallback, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ParquetFileInfo } from "@/common/parquetReader";
import { $t } from "../../i18n/i18nConfig.ts";
import { formatRowRange } from "./parquetAnnounce.ts";
import type { CellCursor } from "./parquetCell.tsx";
interface UseParquetSelectionOptions {
  fileInfo: ParquetFileInfo | null;
  setInspected: Dispatch<
    SetStateAction<import("./useParquetInspector.ts").ParquetInspected | null>
  >;
  dismissProfilePanel: () => void;
}

/**
 * Owns the grid's selection identity: cursor, jump highlight, announcements and the table ref.
 * Page-local row data arrives later, so reveal/keyboard effects live in the companion hooks.
 */
export function useParquetSelection({
  fileInfo,
  setInspected,
  dismissProfilePanel,
}: UseParquetSelectionOptions) {
  /** The virtual table owns scrolling; cursor moves and row jumps go through its ref. */
  const tableRef = useRef<TableRef>(null);
  const cursorRef = useRef<CellCursor | null>(null);
  /** Where the cursor should land once a page turned by keyboard has loaded. */
  const pendingCursor = useRef<PendingCursor | null>(null);
  const [cursor, setCursor] = useState<CellCursor | null>(null);
  /** Absolute row the footer jump aimed at, highlighted until the next navigation. */
  const [targetRow, setTargetRow] = useState<number | null>(null);
  const [rowJump, setRowJump] = useState<number | null>(null);
  /**
   * What a screen reader hears about navigation and search.
   *
   * One region, latest event wins: selection is announced by the inspector (it owns the
   * debounced per-cell message), and this one carries the two answers the reader cannot
   * otherwise get — which page arrived, and whether a search found anything.
   */
  const [announcement, setAnnouncement] = useState("");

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

  /** Every page change drops the inspector, the cursor and the jump highlight. */
  const clearSelection = useCallback(() => {
    setInspected(null);
    selectCell(null);
    setTargetRow(null);
  }, [selectCell, setInspected]);

  const clearPendingCursor = useCallback(() => {
    pendingCursor.current = null;
  }, []);

  const readPendingCursor = useCallback(() => pendingCursor.current, []);

  const setPendingCursor = useCallback((next: PendingCursor | null) => {
    pendingCursor.current = next;
  }, []);

  const announcePage = useCallback(
    (start: number, loaded: number) => {
      const total = fileInfo?.rowCount ?? 0;
      setAnnouncement(formatRowRange(start, loaded, total));
    },
    [fileInfo],
  );

  const announceSearch = useCallback((matches: number) => {
    setAnnouncement(
      matches === 1
        ? $t("parquet.matchCountOne", { count: 1 })
        : $t("parquet.matchCountMany", { count: matches }),
    );
  }, []);

  return {
    tableRef,
    cursorRef,
    cursor,
    targetRow,
    setTargetRow,
    rowJump,
    setRowJump,
    announcement,
    selectCell,
    clearSelection,
    clearPendingCursor,
    readPendingCursor,
    setPendingCursor,
    announcePage,
    announceSearch,
  };
}

export type ParquetSelection = ReturnType<typeof useParquetSelection>;

export interface PendingCursor {
  where: "first" | "last";
  col: number;
}
