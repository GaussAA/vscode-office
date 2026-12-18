/**
 * Wire format for saving one embedded media value through the VS Code save dialog.
 * The webview already holds the bytes, so it sends base64; the host only validates a filename
 * and writes the chosen file, never a path supplied by the page.
 */
export interface ParquetSaveMediaRequest {
  requestId: number;
  /** Suggested basename (no directory); the save dialog lets the user change it. */
  fileName: string;
  base64: string;
}

export interface ParquetSaveMediaResult {
  requestId: number;
  saved: boolean;
  cancelled?: boolean;
  path?: string;
  error?: string;
}
