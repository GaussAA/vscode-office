/**
 * Read sizing for parquet row chunks.
 *
 * The default 5,000-row cache chunk is ideal for ordinary tables, but a preview export can put
 * megabytes of JSON prose in every row. Reading 5,000 such rows — and speculatively prefetching
 * the next 5,000 — decodes gigabytes of ZSTD data on the webview's main thread just to draw one
 * 21-row page. `preview.parquet` has 78 row groups of 1,000 rows and a 4.6 GB uncompressed `rows`
 * column; the old chunk covered five row groups, and the prefetch covered the next five giant ones.
 *
 * These helpers keep the default for light files, align heavy files to one row group per chunk,
 * and let the session refuse a speculative prefetch whose overlapping row groups exceed a byte
 * budget. They never cap what an explicit page read may load.
 */

const PARQUET_CHUNK_TARGET_BYTES = 8 * 1024 * 1024;
const PARQUET_PREFETCH_MAX_BYTES = 48 * 1024 * 1024;
const PARQUET_HEAVY_CHUNK_MIN = 256;
const PARQUET_DEFAULT_CHUNK_SIZE = 5_000;

interface ChunkMetadata {
  row_groups?: Array<{
    num_rows?: bigint | number;
    total_byte_size?: bigint | number;
  }>;
}

interface GroupRange {
  start: number;
  end: number;
  bytes: number;
}

function groupRanges(metadata: unknown): GroupRange[] {
  const groups = (metadata as ChunkMetadata | null)?.row_groups ?? [];
  const ranges: GroupRange[] = [];
  let start = 0;
  for (const group of groups) {
    const rows = Number(group.num_rows ?? 0);
    if (!Number.isFinite(rows) || rows <= 0) continue;
    const bytes = Number(group.total_byte_size ?? 0);
    ranges.push({
      start,
      end: start + rows,
      bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
    });
    start += rows;
  }
  return ranges;
}

/**
 * Pick the row count per cache chunk.
 *
 * - Light files keep the 5,000-row default.
 * - Heavy files use the median row-group row count when that is already ≤5,000, so a chunk is
 *   one row group and decoding is not repeated across chunk boundaries.
 * - If groups themselves are larger than 5,000 rows, fall back to an 8 MB byte target (at least
 *   256 rows). The session still enforces its own floor of the current page size.
 */
export function chooseParquetChunkSize(metadata: unknown, rowCount: number): number {
  if (!Number.isFinite(rowCount) || rowCount <= 0) return PARQUET_DEFAULT_CHUNK_SIZE;
  const ranges = groupRanges(metadata);
  if (ranges.length === 0) return PARQUET_DEFAULT_CHUNK_SIZE;
  const totalBytes = ranges.reduce((sum, range) => sum + range.bytes, 0);
  if (totalBytes <= 0) return PARQUET_DEFAULT_CHUNK_SIZE;
  const averageBytesPerRow = totalBytes / rowCount;
  // The session's chunk size caps the page size, so small/light files must keep the full
  // 5,000-row chunk even when their actual row count is six (the data is then clamped by the
  // row count on read, never by a tiny chunk).
  const readRows = Math.min(PARQUET_DEFAULT_CHUNK_SIZE, rowCount);
  if (averageBytesPerRow * readRows <= PARQUET_CHUNK_TARGET_BYTES) {
    return PARQUET_DEFAULT_CHUNK_SIZE;
  }
  const groupRows = ranges
    .map((range) => range.end - range.start)
    .sort((left, right) => left - right);
  const medianRows = groupRows[Math.floor(groupRows.length / 2)] ?? 0;
  if (medianRows > 0 && medianRows <= PARQUET_DEFAULT_CHUNK_SIZE) {
    return Math.min(rowCount, medianRows);
  }
  const byBytes = Math.floor(PARQUET_CHUNK_TARGET_BYTES / Math.max(averageBytesPerRow, 1));
  return Math.min(
    rowCount,
    Math.max(PARQUET_HEAVY_CHUNK_MIN, Math.min(PARQUET_DEFAULT_CHUNK_SIZE, byBytes || 1)),
  );
}

/**
 * A cost gate for speculative prefetch: allow warming a chunk only when the uncompressed row
 * groups it overlaps are at most `maxBytes` (48 MB by default). Explicit page reads are never
 * blocked; this only stops background work from freezing the UI after a page has rendered.
 */
export function createPrefetchBudget(
  metadata: unknown,
  maxBytes = PARQUET_PREFETCH_MAX_BYTES,
): (start: number, end: number) => boolean {
  const ranges = groupRanges(metadata);
  return (start, end) => {
    if (end <= start) return false;
    let cost = 0;
    for (const range of ranges) {
      if (range.end <= start) continue;
      if (range.start >= end) break;
      cost += range.bytes;
      if (cost > maxBytes) return false;
    }
    return cost <= maxBytes;
  };
}
