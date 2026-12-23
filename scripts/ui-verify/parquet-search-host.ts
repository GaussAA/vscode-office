/**
 * Test harness adapter for the host-side parquet messages.
 *
 * The UI and performance harnesses serve fixture files over HTTP, while search, filter, profile
 * and column scans run in the extension host over a real byte source. This module is bundled
 * with esbuild so the fake host answers each request from the same service the extension uses,
 * against the same fixture bytes, instead of reimplementing (or inventing) the answer in the
 * page. Every number the UI displays is therefore a projection of the served file.
 */
import { readFileSync } from "node:fs";
import type { ByteSource } from "@/common/byteSource";
import type { ParquetColumnFilter } from "@/common/parquetFilter";
import type {
  ParquetColumnScan,
  ParquetEmptyShare,
  ParquetProfile,
} from "@/common/parquetProfileTypes";
import { openParquetFile } from "@/common/parquetReader";
import { filterParquetValues } from "@/service/parquetFilter";
import { readParquetProfile, scanEmptyShares, scanParquetColumn } from "@/service/parquetProfile";
import { searchParquetValues } from "@/service/parquetSearch";

function bytesOf(path: string): Uint8Array {
  const bytes = readFileSync(path);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function bufferOf(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function sourceOf(bytes: Uint8Array): ByteSource {
  return {
    size: bytes.byteLength,
    read: async (offset, length) => bytes.subarray(offset, offset + length),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface HarnessSearchResult {
  rows: number[] | null;
  columns: number[];
  rowCount: number;
  capped: boolean;
  cancelled: boolean;
  scanned: number;
  error?: string;
}

export async function searchFixture(
  path: string,
  query: string,
  columns?: number[],
): Promise<HarnessSearchResult> {
  try {
    const info = await openParquetFile(bufferOf(bytesOf(path)));
    const result = await searchParquetValues(info, query, { columns });
    return {
      rows: result.rows,
      columns: result.columns,
      rowCount: info.rowCount,
      capped: result.capped,
      cancelled: result.cancelled,
      scanned: result.scanned,
    };
  } catch (error) {
    return {
      rows: null,
      columns: [],
      rowCount: 0,
      capped: false,
      cancelled: false,
      scanned: 0,
      error: messageOf(error),
    };
  }
}

export interface HarnessFilterResult {
  rows: number[] | null;
  rowCount: number;
  capped: boolean;
  cancelled: boolean;
  scanned: number;
  error?: string;
}

export async function filterFixture(
  path: string,
  filters: ParquetColumnFilter[],
): Promise<HarnessFilterResult> {
  try {
    const info = await openParquetFile(bufferOf(bytesOf(path)));
    const result = await filterParquetValues(info, filters);
    return {
      rows: result.rows,
      rowCount: info.rowCount,
      capped: result.capped,
      cancelled: result.cancelled,
      scanned: result.scanned,
    };
  } catch (error) {
    return {
      rows: null,
      rowCount: 0,
      capped: false,
      cancelled: false,
      scanned: 0,
      error: messageOf(error),
    };
  }
}

export interface HarnessProfileResult {
  profile: ParquetProfile | null;
  error?: string;
}

/** The metadata profile, answered by the same footer-only service the extension uses. */
export async function profileFixture(path: string): Promise<HarnessProfileResult> {
  try {
    return { profile: await readParquetProfile(sourceOf(bytesOf(path))) };
  } catch (error) {
    return { profile: null, error: messageOf(error) };
  }
}

export interface HarnessColumnScanResult {
  scan: ParquetColumnScan | null;
  error?: string;
}

/** Cardinality/top-N for one column, decoded from the fixture rather than canned per column. */
export async function columnScanFixture(
  path: string,
  name: string,
): Promise<HarnessColumnScanResult> {
  try {
    return { scan: await scanParquetColumn(sourceOf(bytesOf(path)), name) };
  } catch (error) {
    return { scan: null, error: messageOf(error) };
  }
}

export interface HarnessEmptyShareResult {
  shares: ParquetEmptyShare[] | null;
  error?: string;
}

/** The rail-level null/empty shares for structured columns, from the real scan service. */
export async function emptySharesFixture(
  path: string,
  names: string[],
): Promise<HarnessEmptyShareResult> {
  try {
    return { shares: await scanEmptyShares(sourceOf(bytesOf(path)), names) };
  } catch (error) {
    return { shares: null, error: messageOf(error) };
  }
}
