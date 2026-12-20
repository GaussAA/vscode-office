import assert from "node:assert/strict";
import test from "node:test";
import {
  candidateBytes,
  canPreviewMedia,
  collectMedia,
  formatMediaSize,
  mediaPlaceholder,
  mediaOfValue,
  sniffMedia,
  suggestMediaFileName,
} from "@/react/view/parquet/parquetMedia";
import { MAX_MEDIA_PREVIEW_BYTES } from "@/common/mediaSaveTypes";

const bytes = (...parts: Array<string | number[]>): Uint8Array =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? Array.from(part, (character) => character.charCodeAt(0)) : part,
    ),
  );

test("media sniff: raster image containers", () => {
  assert.equal(
    sniffMedia(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0]))?.mime,
    "image/png",
  );
  assert.equal(sniffMedia(bytes([0xff, 0xd8, 0xff, 0xe0]))?.mime, "image/jpeg");
  assert.equal(sniffMedia(bytes("GIF89a"))?.mime, "image/gif");
  assert.equal(sniffMedia(bytes("RIFF", [0, 0, 0, 0], "WEBP"))?.extension, "webp");
  assert.equal(
    sniffMedia(
      bytes(
        "BM",
        Array.from({ length: 20 }, () => 0),
      ),
    )?.mime,
    "image/bmp",
  );
});

test("media preview: a candidate above the preview cap stays saveable but is not decoded", () => {
  assert.equal(canPreviewMedia(MAX_MEDIA_PREVIEW_BYTES), true);
  assert.equal(canPreviewMedia(MAX_MEDIA_PREVIEW_BYTES + 1), false);
});

test("media sniff: video and audio containers", () => {
  assert.equal(sniffMedia(bytes([0, 0, 0, 0x20], "ftypisom", [0]))?.mime, "video/mp4");
  assert.equal(sniffMedia(bytes([0, 0, 0, 0x18], "ftypM4A ", [0]))?.mime, "audio/mp4");
  assert.equal(sniffMedia(bytes([0x1a, 0x45, 0xdf, 0xa3, 0]))?.mime, "video/webm");
  assert.equal(sniffMedia(bytes("RIFF", [0, 0, 0, 0], "WAVE"))?.mime, "audio/wav");
  assert.equal(sniffMedia(bytes("OggS", [0]))?.mime, "audio/ogg");
  assert.equal(sniffMedia(bytes("fLaC", [0]))?.mime, "audio/flac");
  assert.equal(sniffMedia(bytes("ID3", [4, 0]))?.mime, "audio/mpeg");
  assert.equal(sniffMedia(bytes([0xff, 0xfb, 0x90, 0x64]))?.extension, "mp3");
});

test("media sniff: SVG, AVIF and HEIC are recognised only as unsupported candidates", () => {
  assert.deepEqual(sniffMedia(bytes("<svg xmlns='http://www.w3.org/2000/svg'>", [0])), {
    kind: "image",
    mime: "image/svg+xml",
    extension: "svg",
    supported: false,
  });
  assert.deepEqual(sniffMedia(bytes([0, 0, 0, 0x20], "ftypavif", [0])), {
    kind: "image",
    mime: "image/avif",
    extension: "avif",
    supported: false,
  });
  assert.deepEqual(sniffMedia(bytes([0, 0, 0, 0x20], "ftypheic", [0])), {
    kind: "image",
    mime: "image/heic",
    extension: "heic",
    supported: false,
  });
  // An ordinary MP4 brand is still a supported video.
  assert.equal(sniffMedia(bytes([0, 0, 0, 0x20], "ftypisom", [0]))?.supported, true);
});

test("media sniff: text and arbitrary binary are not media", () => {
  assert.equal(sniffMedia(bytes("hello world")), null);
  assert.equal(sniffMedia(bytes("data:video/mp4;base64,AAAA")), null);
  assert.equal(sniffMedia(bytes([0, 1, 2, 255])), null);
  assert.equal(mediaOfValue("not bytes"), null);
  assert.equal(mediaOfValue(bytes("plain text")), null);
});

test("media placeholder and byte sizes are bounded and readable", () => {
  const video = sniffMedia(bytes([0, 0, 0, 0x20], "ftypisom"));
  assert.ok(video);
  assert.equal(mediaPlaceholder(video, 3_317_088), "[video/mp4 · 3.2 MB]");
  assert.equal(formatMediaSize(900), "900 B");
  assert.equal(formatMediaSize(1536), "1.5 KB");
});

test("media collector finds nested media in document order and ignores ordinary bytes", () => {
  const video = bytes([0, 0, 0, 0x20], "ftypisom", [0]);
  const image = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0]);
  const value = {
    inputs: { video: { bytes: video, path: null }, question: "?" },
    images: [image, new Uint8Array([1, 2, 3])],
    audio: { bytes: new Uint8Array([0xff, 0xfb, 0x90, 0x64]) },
  };
  const collected = collectMedia(value, []);
  assert.deepEqual(
    collected.candidates.map((candidate) => [candidate.path, candidate.mime]),
    [
      ["inputs.video.bytes", "video/mp4"],
      ["images[0]", "image/png"],
      ["audio.bytes", "audio/mpeg"],
    ],
  );
  assert.equal(collected.truncated, false);
  // The path prefix is exactly what the caller passed; the caller uses the selected column.
  const top = collectMedia({ video: { bytes: video } }, ["inputs"]);
  assert.equal(top.candidates[0].path, "inputs.video.bytes");
});

test("media collector caps candidates at 20 and marks more", () => {
  const image = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0]);
  const collected = collectMedia(
    Array.from({ length: 22 }, () => image),
    ["photos"],
  );
  assert.equal(collected.candidates.length, 20);
  assert.equal(collected.truncated, true);
  assert.equal(collected.candidates[0].path, "photos[0]");
  assert.equal(collected.candidates[19].path, "photos[19]");
});

test("media suggested filename carries column, row and relative path", () => {
  const sample = {
    kind: "video" as const,
    mime: "video/mp4",
    extension: "mp4",
    supported: true,
    path: "inputs.video.bytes",
    bytes: new Uint8Array([0]),
    byteLength: 1,
  };
  assert.equal(suggestMediaFileName(sample, "inputs", 7), "inputs-row8-video.mp4");
  assert.equal(
    suggestMediaFileName(
      { ...sample, kind: "image", mime: "image/png", extension: "png", path: "images[0]" },
      "photo",
      0,
    ),
    "photo-row1-images-0.png",
  );
  assert.equal(suggestMediaFileName({ ...sample, path: "inputs" }, "inputs", 0), "inputs-row1.mp4");
});

test("media collector finds nested data-URL audio and images alongside raw bytes", () => {
  const raw = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0]);
  const collected = collectMedia(
    {
      raw,
      audio: "data:audio/wav;base64,UklGRg==",
      nested: [{ image: "data:image/png;base64,iVBORw0KGgo=" }],
      plain: "data:text/plain;base64,AAAA",
    },
    ["payload"],
  );
  assert.deepEqual(
    collected.candidates.map((candidate) => [candidate.path, candidate.kind, candidate.mime]),
    [
      ["payload.raw", "image", "image/png"],
      ["payload.audio", "audio", "audio/wav"],
      ["payload.nested[0].image", "image", "image/png"],
    ],
  );
  const audio = collected.candidates[1];
  assert.equal(audio.byteLength, 4);
  assert.equal(audio.bytes, undefined);
  assert.deepEqual(Array.from(candidateBytes(audio) ?? []), [0x52, 0x49, 0x46, 0x46]);
  assert.equal(collected.candidates[0].bytes?.byteLength, raw.byteLength);
});
