/**
 * Fixtures for the UI verification run.
 *
 * Everything except the committed zstd sample is generated locally, so the suite has no
 * network dependency: the zstd file is the one upstream couldn't read (the reason this
 * fork exists), and the big/mixed files are written by hyparquet-writer. The nested
 * sample is the unit-test fixture, served as-is so both layers cover the same file.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parquetMetadata } from "hyparquet";
import { parquetWriteBuffer } from "hyparquet-writer";
import { ByteWriter } from "hyparquet-writer/src/bytewriter.js";
import { writeMetadata } from "hyparquet-writer/src/metadata.js";

const here = dirname(fileURLToPath(import.meta.url));
export const repoRoot = join(here, "..", "..");

/** Committed sample: 300 rows, two DOUBLE/FLOAT columns, ZSTD compressed. */
const zstdSample = join(here, "fixtures", "zstd.parquet");

/**
 * Committed sample: a one-paragraph docx. Without it the harness hands the Word route an
 * empty buffer, the viewer renders "Empty file content", and "the route mounted" says
 * nothing about whether the editor works. A .docx is a zip, so it is generated once and
 * committed rather than built here.
 */
const docxSample = join(here, "fixtures", "smoke.docx");

/** Committed unit-test fixture: one scalar, one LIST<UTF8>, one plain STRUCT. */
const nestedSample = join(repoRoot, "test", "fixtures", "parquet-list-column.parquet");

const BIG_ROWS = 250_000;
const EDIT_LIMIT = 200_000;

function writeIfMissing(path, create) {
  if (existsSync(path) && statSync(path).size > 0) return path;
  const bytes = create();
  writeFileSync(path, new Uint8Array(bytes));
  return path;
}

/**
 * Re-encode a parquet footer after `mutate(metadata)`, keeping every data page byte-for-byte.
 *
 * The writer's `statistics` switch is file-wide, so a fixture with a column group that really
 * lacks statistics (partial answer) or a column that lacks them entirely (missing) has to be
 * produced by editing the serialized metadata. That keeps the UI's profile states backed by
 * real footer bytes instead of a canned reply.
 */
function rewriteFooter(buffer, mutate) {
  const bytes = new Uint8Array(buffer);
  const metadataLength = new DataView(buffer).getUint32(bytes.length - 8, true);
  const metadataStart = bytes.length - 8 - metadataLength;
  const metadata = parquetMetadata(buffer);
  mutate(metadata);
  const writer = new ByteWriter();
  writeMetadata(writer, metadata);
  const encoded = writer.getBytes();
  const out = new Uint8Array(metadataStart + encoded.length + 8);
  out.set(bytes.subarray(0, metadataStart));
  out.set(encoded, metadataStart);
  new DataView(out.buffer).setUint32(metadataStart + encoded.length, encoded.length, true);
  out.set([0x50, 0x41, 0x52, 0x31], metadataStart + encoded.length + 4);
  return out;
}

export function createFixtures(cacheDir) {
  mkdirSync(cacheDir, { recursive: true });
  if (!existsSync(zstdSample)) {
    throw new Error(`missing committed fixture: ${zstdSample}`);
  }
  if (!existsSync(docxSample)) {
    throw new Error(`missing committed fixture: ${docxSample}`);
  }
  if (!existsSync(nestedSample)) {
    throw new Error(`missing committed fixture: ${nestedSample}`);
  }

  const mixed = writeIfMissing(join(cacheDir, "mixed.parquet"), () => {
    const n = 300;
    const ids = new Int32Array(n);
    const names = [];
    const flags = [];
    const scores = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      ids[i] = i + 1;
      names.push(`service-${String.fromCharCode(97 + (i % 26))}-${i}`);
      flags.push(i % 3 === 0);
      scores[i] = Math.round(Math.sin(i / 7) * 10000) / 100;
    }
    return parquetWriteBuffer({
      columnData: [
        { name: "id", data: ids, type: "INT32" },
        { name: "name", data: names, type: "STRING" },
        { name: "active", data: flags, type: "BOOLEAN" },
        { name: "score", data: scores, type: "DOUBLE" },
      ],
    });
  });

  const empty = writeIfMissing(join(cacheDir, "empty.parquet"), () =>
    parquetWriteBuffer({
      columnData: [{ name: "id", data: new Int32Array(0), type: "INT32" }],
    }),
  );

  // The four profile states, from real footer statistics: `id` and `name` are fully covered
  // (`name` has 60 real nulls in 300 rows), `active` has no statistics at all, and `score`
  // carries statistics only in its first of two row groups.
  const stats = writeIfMissing(join(cacheDir, "stats.parquet"), () => {
    const n = 300;
    const ids = new Int32Array(n);
    const names = [];
    const flags = [];
    const scores = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      ids[i] = i + 1;
      names.push(i % 5 === 0 ? null : `user-${i % 10}`);
      flags.push(i % 3 === 0);
      scores[i] = Math.round(Math.sin(i / 7) * 1000) / 10;
    }
    const buffer = parquetWriteBuffer({
      rowGroupSize: 150,
      columnData: [
        { name: "id", data: ids, type: "INT32" },
        { name: "name", data: names, type: "STRING", nullable: true },
        { name: "active", data: flags, type: "BOOLEAN" },
        { name: "score", data: scores, type: "DOUBLE" },
      ],
    });
    return rewriteFooter(buffer, (metadata) => {
      for (const [groupIndex, group] of metadata.row_groups.entries()) {
        for (const chunk of group.columns) {
          const name = chunk.meta_data?.path_in_schema?.[0];
          if (name === "active" || (name === "score" && groupIndex === 1)) {
            delete chunk.meta_data.statistics;
          }
        }
      }
    });
  });

  const types = writeIfMissing(join(cacheDir, "types.parquet"), () => {
    const longName = "a very long column name with spaces 中文";
    return parquetWriteBuffer({
      statistics: false,
      columnData: [
        { name: "id", data: [1, 2, 3], type: "INT32" },
        { name: "missing", data: [null, null, null], type: "STRING", nullable: true },
        { name: "when", data: [0, 1_700_000_000_000, 1_700_000_100_000], type: "TIMESTAMP" },
        { name: longName, data: ["alpha", "beta", "gamma"], type: "STRING" },
        {
          name: "blob",
          data: [new Uint8Array([0, 1, 2, 255]), new Uint8Array([9]), new Uint8Array(0)],
          type: "BYTE_ARRAY",
        },
      ],
    });
  });

  // A wide page for the schema jump, with URL cells and JSON-in-a-string cells exactly as
  // Polars writes them (`task_ids` is a STRING containing `'["…"]'`, not a parquet LIST).
  const preview = writeIfMissing(join(cacheDir, "preview.parquet"), () => {
    const n = 6;
    const ids = new Int32Array(n);
    const titles = [];
    const tags = [];
    const meta = [];
    const urls = [];
    for (let i = 0; i < n; i++) {
      ids[i] = i + 1;
      titles.push(`dataset-${i + 1}`);
      tags.push(i === 0 ? "[]" : `["task-${i}","language-${i}"]`);
      meta.push(`{"source":"hf","index":${i},"ok":true}`);
      urls.push(
        i === 0
          ? "https://huggingface.co/datasets/alpha"
          : i === 1
            ? "javascript:alert(1)"
            : i === 2
              ? "https://user:pass@example.com/private"
              : `https://huggingface.co/datasets/alpha-${i}`,
      );
    }
    const fillers = Array.from({ length: 7 }, (_, index) => ({
      name: `filler_${index + 1}`,
      data: Array.from({ length: n }, (_, row) => `value-${index + 1}-${row}`),
      type: "STRING",
    }));
    return parquetWriteBuffer({
      statistics: false,
      columnData: [
        { name: "id", data: ids, type: "INT32" },
        { name: "title", data: titles, type: "STRING" },
        { name: "tags_json", data: tags, type: "STRING" },
        { name: "meta_json", data: meta, type: "STRING" },
        ...fillers,
        { name: "url", data: urls, type: "STRING" },
      ],
    });
  });

  // A wide page for the schema jump's glide. The 12-column preview only overflows the default
  // viewport by ~265 px, which is not enough range to tell a real animation from a teleport or
  // to land a middle column centred; this one keeps several screens of travel on both sides.
  const wide = writeIfMissing(join(cacheDir, "wide.parquet"), () => {
    const n = 80;
    const columnData = [
      { name: "id", data: Int32Array.from({ length: n }, (_, row) => row + 1), type: "INT32" },
    ];
    for (let column = 1; column <= 47; column++) {
      columnData.push({
        name: `field_${column}`,
        data: Array.from({ length: n }, (_, row) => `value-${column}-${row}`),
        type: "STRING",
      });
    }
    return parquetWriteBuffer({ statistics: false, columnData });
  });

  const bad = writeIfMissing(join(cacheDir, "bad.parquet"), () => {
    const text = new TextEncoder().encode("this is not a parquet file\n");
    return text.buffer.slice(text.byteOffset, text.byteOffset + text.byteLength);
  });

  const big = writeIfMissing(join(cacheDir, "big.parquet"), () => {
    const ids = new Int32Array(BIG_ROWS);
    const values = new Float64Array(BIG_ROWS);
    for (let i = 0; i < BIG_ROWS; i++) {
      ids[i] = i + 1;
      values[i] = Math.sin(i / 100) * 1000;
    }
    return parquetWriteBuffer({
      columnData: [
        { name: "id", data: ids, type: "INT32" },
        { name: "value", data: values, type: "DOUBLE" },
      ],
    });
  });

  // Embedded media: a real PNG (reuses the repo logo), a generated WAV and a bare MP4 header
  // for the media card placeholder. Playback is exercised against real bytes in the smoke probe
  // and manual shots run; this fixture keeps the card/activation/zoom/save UI cheap and repeatable.
  const media = writeIfMissing(join(cacheDir, "media.parquet"), () => {
    const png = new Uint8Array(readFileSync(join(repoRoot, "image", "logo.png")));
    const rate = 8000;
    const samples = 1600;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(36 + samples * 2, 4);
    wav.write("WAVE", 8);
    wav.write("fmt ", 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(samples * 2, 40);
    for (let index = 0; index < samples; index++) {
      wav.writeInt16LE(
        Math.round(12000 * Math.sin((2 * Math.PI * 440 * index) / rate)),
        44 + index * 2,
      );
    }
    const wavBytes = new Uint8Array(wav);
    const clip = Uint8Array.from([
      0,
      0,
      0,
      0x18,
      ...Array.from("ftypisom", (character) => character.charCodeAt(0)),
      0,
      0,
      0,
      0,
    ]);
    return parquetWriteBuffer({
      statistics: false,
      columnData: [
        { name: "id", data: new Int32Array([1, 2]), type: "INT32" },
        { name: "picture", data: [png, png], type: "BYTE_ARRAY" },
        { name: "sound", data: [wavBytes, wavBytes], type: "BYTE_ARRAY" },
        { name: "clip", data: [clip, clip], type: "BYTE_ARRAY" },
        { name: "note", data: ["first", "second"], type: "STRING" },
      ],
    });
  });

  // A Markdown value + a plain prose value: the panel should render the first and leave the
  // second as readable text. Remote images must become links (CSP has no remote img-src); raw
  // HTML/script/onerror must be sanitized away.
  const markdown = writeIfMissing(join(cacheDir, "markdown.parquet"), () => {
    const readme = [
      "---",
      "license: mit",
      "pretty_name: Demo frontmatter",
      "---",
      "",
      "# Demo README",
      "",
      "A **bold** paragraph with [external](https://example.com/docs) and [bad](javascript:alert(1)).",
      "",
      "| Name | Value |",
      "| --- | --- |",
      "| rows | 42 |",
      "",
      "```ts",
      "const answer = 42;",
      "```",
      "",
      "- first item",
      "- second item",
      "",
      "![remote badge](https://example.com/badge.png)",
      "![inline pixel](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lz1YAAAAAElFTkSuQmCC)",
      "",
      "<script>window.__mdXss = true</script>",
      '<img src="x" onerror="window.__mdXss = true">',
    ].join("\n");
    return parquetWriteBuffer({
      statistics: false,
      columnData: [
        { name: "id", data: new Int32Array([1]), type: "INT32" },
        { name: "text", data: [readme], type: "STRING" },
        {
          name: "plain",
          data: ["Taken from: https://huggingface.co/datasets/example/plain"],
          type: "STRING",
        },
      ],
    });
  });

  return {
    sample: zstdSample,
    sampleBytes: readFileSync(zstdSample).byteLength,
    docx: docxSample,
    nested: nestedSample,
    mixed,
    empty,
    stats,
    types,
    preview,
    wide,
    media,
    markdown,
    bad,
    big,
    bigRows: BIG_ROWS,
    editLimit: EDIT_LIMIT,
  };
}
