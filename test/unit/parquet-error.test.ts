import assert from "node:assert/strict";
import test from "node:test";
import {
  OVERSIZED_DICTIONARY_BYTES,
  describeParquetFailure,
  findOversizedDictionary,
} from "@/react/view/parquet/parquetError";

/**
 * The error state used to show the parser's own words — `parquet file invalid (footer != PAR1)`
 * — and nothing else. These are the failures a parquet file actually produces in practice; a
 * mapping that guesses wrong is worse than the raw message, so anything unknown passes through.
 */

test("failure: a broken footer reads as a truncated file", () => {
  const failure = describeParquetFailure("parquet file invalid (footer != PAR1)");
  assert.equal(failure?.kind, "truncated");
  assert.equal(
    failure?.kind === "truncated" ? failure.raw : null,
    "parquet file invalid (footer != PAR1)",
  );
});

test("failure: an unsupported codec names the codec", () => {
  const failure = describeParquetFailure("parquet unsupported compression codec: ZSTD");
  assert.equal(failure?.kind, "codec");
  assert.equal(failure?.kind === "codec" ? failure.codec : null, "ZSTD");
});

test("failure: a file that was never parquet reads as truncated", () => {
  assert.equal(
    describeParquetFailure("not a parquet file: missing magic bytes")?.kind,
    "truncated",
  );
});

test("failure: an oversized zstd page names the writer-side cause", () => {
  const failure = describeParquetFailure("invalid zstd data");
  assert.equal(failure?.kind, "zstd-page");
  assert.equal(failure?.raw, "invalid zstd data");
});

test("failure: an unrecognised message is passed through unchanged", () => {
  const failure = describeParquetFailure("Unexpected end of buffer");
  assert.equal(failure?.kind, "other");
  assert.equal(failure?.raw, "Unexpected end of buffer");
});

test("failure: no message, no failure", () => {
  assert.equal(describeParquetFailure(null), null);
  assert.equal(describeParquetFailure(undefined), null);
  assert.equal(describeParquetFailure("   "), null);
});

test("dictionary guard: reports the largest oversized dictionary column", () => {
  const metadata = {
    row_groups: [
      {
        columns: [
          {
            meta_data: {
              path_in_schema: ["rows"],
              dictionary_page_offset: 10n,
              total_uncompressed_size: 2_000_000_000n,
            },
          },
          {
            meta_data: {
              path_in_schema: ["big"],
              dictionary_page_offset: 20n,
              total_uncompressed_size: 700_000_000n,
            },
          },
          { meta_data: { path_in_schema: ["plain"], total_uncompressed_size: 2_000_000_000n } },
        ],
      },
    ],
  };
  assert.deepEqual(findOversizedDictionary(metadata), {
    column: "rows",
    bytes: 2_000_000_000,
  });
  assert.equal(OVERSIZED_DICTIONARY_BYTES, 512 * 1024 * 1024);
});

test("dictionary guard: a large dictionary only in a later row group does not block opening", () => {
  const metadata = {
    row_groups: [
      {
        columns: [
          {
            meta_data: {
              path_in_schema: ["rows"],
              total_uncompressed_size: 2_850_922n,
            },
          },
        ],
      },
      {
        columns: [
          {
            meta_data: {
              path_in_schema: ["rows"],
              dictionary_page_offset: 786139632n,
              total_uncompressed_size: 769_293_434n,
            },
          },
        ],
      },
    ],
  };
  assert.equal(findOversizedDictionary(metadata), null);
});

test("dictionary guard: ordinary files pass", () => {
  assert.equal(findOversizedDictionary(null), null);
  assert.equal(findOversizedDictionary({ row_groups: [] }), null);
  assert.equal(
    findOversizedDictionary({
      row_groups: [
        {
          columns: [
            {
              meta_data: {
                path_in_schema: ["id"],
                dictionary_page_offset: 4n,
                total_uncompressed_size: 1_000_000n,
              },
            },
          ],
        },
      ],
    }),
    null,
  );
});
