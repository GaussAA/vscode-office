import type { ParquetColumnFilter } from "./parquetFilter";

/** Hard cap on returned matching row indexes; the UI says when the list was capped. */
export const PARQUET_FILTER_MAX_MATCHES = 50_000;

export interface ParquetFilterRequest {
  requestId: number;
  filters: ParquetColumnFilter[];
  /** False for inline/unsaved documents whose bytes cannot be fingerprinted. */
  cacheable?: boolean;
}

export interface ParquetFilterCancel {
  requestId: number;
}

export interface ParquetFilterProgress {
  requestId: number;
  scanned: number;
  total: number;
  matches: number;
}

export interface ParquetFilterData {
  requestId: number;
  rows: number[] | null;
  rowCount: number;
  capped: boolean;
  cancelled: boolean;
  scanned: number;
  error?: string;
}
