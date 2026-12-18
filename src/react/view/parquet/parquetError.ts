/**
 * Library errors are precise for whoever wrote the parser and useless for whoever opened the
 * file: the table used to show `parquet file invalid (footer != PAR1)` and nothing else. This
 * maps the handful of failures a parquet file can actually produce onto a sentence the reader
 * can act on, and keeps the original for the folding section underneath.
 *
 * The mapping is deliberately coarse. A wrong guess ("your file is truncated") costs more than
 * the raw message, so anything unrecognised falls through to `other` and shows as-is.
 */
export type ParquetFailure =
  | { kind: "truncated"; raw: string }
  | { kind: "codec"; codec: string; raw: string }
  | { kind: "zstd-page"; raw: string }
  | { kind: "other"; raw: string };

/**
 * A dictionary page this large cannot be decoded in the webview without exhausting it; the
 * pure-JS ZSTD decoder also gives up before the table can render. The number is a guard against
 * downloading and inflating such a page, not a format limit: a writer that produced one needs
 * a smaller row group (the same values in many small dictionary pages).
 */
export const OVERSIZED_DICTIONARY_BYTES = 512 * 1024 * 1024;

interface MetadataColumn {
  meta_data?: {
    path_in_schema?: string[];
    dictionary_page_offset?: bigint | number;
    total_uncompressed_size?: bigint | number;
    encodings?: string[];
  };
}

interface MetadataShape {
  row_groups?: Array<{ columns?: MetadataColumn[] }>;
}

/**
 * The largest dictionary-encoded column above the guard in the **opening** row group, or null.
 *
 * A multi-row-group file can legitimately contain one later group whose dictionary is larger
 * than the guard (the 7.3.0 preview.parquet has 78 groups; group 0 is a small plain chunk while
 * group 55 is a 769 MB dictionary that the decoder can still inflate). Rejecting the whole file
 * for a later group turned a valid 882 MB file into "invalid zstd data" before any row loaded.
 * The guard exists to avoid downloading/inflating the first screen's pathological page; later
 * pages report the decoder's own zstd-page failure if one is genuinely undecodable.
 */
export function findOversizedDictionary(
  metadata: unknown,
): { column: string; bytes: number } | null {
  const openingGroup = (metadata as MetadataShape | null)?.row_groups?.[0];
  let worst: { column: string; bytes: number } | null = null;
  for (const entry of openingGroup?.columns ?? []) {
    const md = entry.meta_data;
    if (!md || md.dictionary_page_offset === undefined || md.dictionary_page_offset === null) {
      continue;
    }
    const bytes = Number(md.total_uncompressed_size ?? 0);
    if (bytes <= OVERSIZED_DICTIONARY_BYTES) continue;
    if (!worst || bytes > worst.bytes) {
      worst = { column: md.path_in_schema?.[0] ?? "unknown", bytes };
    }
  }
  return worst;
}

export function describeParquetFailure(message: string | null | undefined): ParquetFailure | null {
  const raw = (message ?? "").trim();
  if (!raw) return null;
  const codec = /unsupported compression codec:\s*([A-Za-z0-9_.-]+)/i.exec(raw);
  if (codec) return { kind: "codec", codec: codec[1], raw };
  // hyparquet reports a file that ended early, or was never parquet, in several ways that all
  // mean the same thing here: `footer != PAR1`, `invalid parquet file`, `not a parquet file`.
  if (/footer|PAR1|magic|not a parquet|invalid parquet/i.test(raw)) {
    return { kind: "truncated", raw };
  }
  // fzstd's one-shot decoder gives up on a page whose decompressed size is in the
  // gigabytes. That is a real (if pathological) writer output, not a corrupt footer: Polars
  // can produce one huge RLE_DICTIONARY page for an all-unique text column. The raw message
  // alone sends readers looking for a broken file; name the cause and the rewrite instead.
  if (/invalid zstd data/i.test(raw)) return { kind: "zstd-page", raw };
  return { kind: "other", raw };
}
