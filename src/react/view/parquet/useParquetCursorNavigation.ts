import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { ParquetFileInfo } from "@/common/parquetReader";
import type { CellCursor } from "./parquetCell.tsx";
import type { ParquetInspected } from "./useParquetInspector.ts";
import type { ParquetSelection } from "./useParquetSelection.ts";

interface UseParquetCursorNavigationOptions {
  selection: ParquetSelection;
  fileInfo: ParquetFileInfo | null;
  visiblePageRows: Record<string, unknown>[];
  rowNumbers: number[];
  loadedPage: number;
  page: number;
  setInspected: Dispatch<SetStateAction<ParquetInspected | null>>;
  tableWrapRef: RefObject<HTMLDivElement | null>;
}

/**
 * Connects selection state to the rows that are actually on screen: reveal a cursor cell,
 * restore a cursor after a keyboard page turn, scroll a jumped row into view and move DOM focus.
 */
export function useParquetCursorNavigation({
  selection,
  fileInfo,
  visiblePageRows,
  rowNumbers,
  loadedPage,
  page,
  setInspected,
  tableWrapRef,
}: UseParquetCursorNavigationOptions) {
  const { tableRef, cursor, targetRow, selectCell, readPendingCursor, clearPendingCursor } =
    selection;
  /** Pending focus retry while the virtual list renders the cursor's row. */
  const focusTimer = useRef(0);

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
    [selectCell, fileInfo, visiblePageRows, rowNumbers, setInspected],
  );

  // Bring the jumped-to row into view once its page has rendered; without this the right page
  // loads but the target row can sit below the fold and the user hunts for it. With a virtual
  // table the row may not be in the DOM at all, so the scroller is asked instead of the DOM.
  useEffect(() => {
    if (targetRow == null) return;
    const index = rowNumbers.indexOf(targetRow);
    if (index < 0) return;
    tableRef.current?.scrollTo({ index });
  }, [targetRow, page, rowNumbers, tableRef]);

  // A page turned from the keyboard has to put the cursor back: `goToPage` clears it, and the
  // row it should land on ("last" = the previous page's final row) is only known once the new
  // page's rows have arrived.
  useEffect(() => {
    const pending = readPendingCursor();
    // Both halves have to agree before the cursor is restored: applying it against the previous
    // page's rows is what put "row 1" next to a value from row 251.
    if (!pending || rowNumbers.length === 0 || loadedPage !== page) return;
    clearPendingCursor();
    revealCursor({ row: pending.where === "first" ? 0 : rowNumbers.length - 1, col: pending.col });
  }, [rowNumbers, loadedPage, page, revealCursor, readPendingCursor, clearPendingCursor]);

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
  }, [cursor, rowNumbers, tableRef, tableWrapRef, focusTimer]);

  return { revealCursor };
}
