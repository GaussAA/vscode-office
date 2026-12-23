/**
 * One column pass shared by whole-file search and filtering.
 *
 * Flat columns are read page by page so each page is decompressed once. Nested columns are
 * read as assembled row chunks because their physical pages do not map to row indexes.
 * Callers own the predicate and what a match means; cancellation is thrown by the caller's
 * `checkCancelled` hook, so each operation can keep its own cancellation type.
 */
import { parquetRead, parquetReadObjects, type AsyncBuffer, type FileMetaData } from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { formatCellValue, isBinaryType } from "@/common/parquetCellFormat";
import {
  createParquetDataReadSupport,
  parquetReadJsonParsers,
  type ParquetColumnInfo,
} from "@/common/parquetReader";

export const NESTED_CHUNK_ROWS = 20_000;
export const PROGRESS_INTERVAL_MS = 100;

/**
 * A declared text STRING is already its display text, so the formatter only adds a call and,
 * for a multi-megabyte readme, nothing else. Raw BYTE_ARRAY bytes go through the formatter to
 * the same hex projection the table uses; a legacy lossy string is also formatted as hex.
 */
export function cellSearchText(value: unknown, type: string): string {
  return typeof value === "string" && !isBinaryType(type) ? value : formatCellValue(value, type);
}

export interface ParquetColumnScanHooks {
  rowCount: number;
  checkCancelled: () => void;
  /** Called after each decoded page or assembled chunk with the row where it started. */
  onRow: (row: number) => void;
  /** Called once for each row whose value satisfied the caller's predicate. */
  onMatch: (row: number) => void;
  matches: (value: unknown, row: number) => boolean;
}

export async function scanParquetColumn(
  file: AsyncBuffer,
  metadata: FileMetaData,
  column: ParquetColumnInfo,
  hooks: ParquetColumnScanHooks,
): Promise<void> {
  if (column.nested) {
    await scanNestedColumn(file, metadata, column, hooks);
    return;
  }
  await scanFlatColumn(file, metadata, column, hooks);
}

async function scanFlatColumn(
  file: AsyncBuffer,
  metadata: FileMetaData,
  column: ParquetColumnInfo,
  hooks: ParquetColumnScanHooks,
): Promise<void> {
  let lastRow = -1;
  await parquetRead({
    file,
    metadata,
    columns: [column.name],
    compressors,
    utf8: false,
    parsers: parquetReadJsonParsers,
    onPage: ({ columnData, rowStart }) => {
      hooks.checkCancelled();
      for (let offset = 0; offset < columnData.length; offset++) {
        const row = rowStart + offset;
        if (row >= 0 && row < hooks.rowCount && hooks.matches(columnData[offset], row)) {
          hooks.onMatch(row);
        }
      }
      if (rowStart !== lastRow) {
        lastRow = rowStart;
        hooks.onRow(rowStart);
      }
    },
  });
}

async function scanNestedColumn(
  file: AsyncBuffer,
  metadata: FileMetaData,
  column: ParquetColumnInfo,
  hooks: ParquetColumnScanHooks,
): Promise<void> {
  const support = createParquetDataReadSupport(metadata);
  for (let start = 0; start < hooks.rowCount; start += NESTED_CHUNK_ROWS) {
    hooks.checkCancelled();
    const end = Math.min(hooks.rowCount, start + NESTED_CHUNK_ROWS);
    const rows = await parquetReadObjects({
      file,
      metadata,
      columns: [column.name],
      rowStart: start,
      rowEnd: end,
      rowFormat: "object",
      utf8: false,
      parsers: support.parsers,
      compressors,
    });
    support.repairRows(rows);
    for (let offset = 0; offset < rows.length; offset++) {
      const row = start + offset;
      if (row < hooks.rowCount && hooks.matches(rows[offset][column.name], row)) {
        hooks.onMatch(row);
      }
    }
    hooks.onRow(end);
  }
}
