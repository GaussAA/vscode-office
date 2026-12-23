import {
  useCallback,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type SetStateAction,
} from "react";
import type { ParquetFileInfo } from "@/common/parquetReader";
import { ROW_HEIGHT } from "./parquetLayout.ts";
import { resolveParquetKey } from "./parquetKeymap.ts";
import type { ParquetInspected } from "./useParquetInspector.ts";
import type { ParquetSelection } from "./useParquetSelection.ts";

interface UseParquetKeyboardOptions {
  selection: ParquetSelection;
  revealCursor: (next: { row: number; col: number } | null) => void;
  fileInfo: ParquetFileInfo | null;
  /** Absolute positions of the columns rendered in the grid; hidden columns are absent. */
  visibleColumns: readonly number[];
  visiblePageRows: Record<string, unknown>[];
  rowNumbers: number[];
  displayedPage: number;
  displayedPageCount: number;
  goToDisplayedPage: (next: number) => void;
  tableBodyHeight: number;
  tableWrapRef: RefObject<HTMLDivElement | null>;
  inspected: ParquetInspected | null;
  setInspected: Dispatch<SetStateAction<ParquetInspected | null>>;
  getFullText: () => string;
  copyValue: (text: string) => void;
}

/**
 * Grid keyboard cursor: arrows move, Home/End jump to first/last column, Enter inspects,
 * Escape dismisses. The cells themselves are spans, so without this the table is mouse-only.
 * This hook only translates keys into selection/page actions; those owners stay authoritative.
 */
export function useParquetKeyboard({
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
}: UseParquetKeyboardOptions) {
  const { cursorRef, setPendingCursor, selectCell } = selection;
  const handleTableKeyDown = useCallback(
    (event: ReactKeyboardEvent) => {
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
        cols: visibleColumns.length,
        columns: visibleColumns,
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
          const column =
            current && visibleColumns.includes(current.col)
              ? fileInfo.columns[current.col]
              : undefined;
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
          const currentCol = cursorRef.current?.col;
          const pendingCol =
            currentCol !== undefined && visibleColumns.includes(currentCol)
              ? currentCol
              : (visibleColumns[0] ?? 0);
          setPendingCursor({ where: action.where, col: pendingCol });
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
      visibleColumns,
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
      cursorRef,
      setPendingCursor,
      setInspected,
      tableWrapRef,
    ],
  );

  return { handleTableKeyDown };
}
