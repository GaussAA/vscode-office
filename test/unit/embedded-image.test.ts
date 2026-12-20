import assert from "node:assert/strict";
import test from "node:test";
import {
  embeddedMediaBytes,
  embeddedMediaSummary,
  embeddedImageBytes,
  embeddedImageSummary,
  parseEmbeddedMedia,
  parseEmbeddedImage,
} from "@/common/embeddedImage";
import { preview } from "@/react/view/entry/entryFormat";
import { readSelection } from "@/react/view/entry/entrySelection";

const payload = "A".repeat(4_000);
const dataUrl = (mime = "image/jpeg", body = payload) => `data:${mime};base64,${body}`;

test("embedded image: supported raster data URLs are recognized without decoding", () => {
  assert.deepEqual(parseEmbeddedImage(dataUrl("image/jpeg")), {
    mime: "image/jpeg",
    format: "jpeg",
    bytes: 3_000,
  });
  assert.equal(parseEmbeddedImage(dataUrl("image/png"))?.format, "png");
  assert.equal(parseEmbeddedImage(dataUrl("image/gif"))?.format, "gif");
  assert.equal(parseEmbeddedImage(dataUrl("image/webp"))?.format, "webp");
  assert.equal(parseEmbeddedImage(dataUrl("image/bmp"))?.format, "bmp");
  assert.equal(parseEmbeddedImage(dataUrl("image/jpg"))?.mime, "image/jpeg");
  assert.equal(parseEmbeddedImage(dataUrl("IMAGE/JPEG"))?.mime, "image/jpeg");
});

test("embedded image: SVG, remote URLs, other data URLs and plain text stay text", () => {
  assert.equal(parseEmbeddedImage(dataUrl("image/svg+xml")), null);
  assert.equal(parseEmbeddedImage(dataUrl("image/avif")), null);
  assert.equal(parseEmbeddedImage("https://example.com/a.jpg"), null);
  assert.equal(parseEmbeddedImage("data:image/jpeg,not-base64"), null);
  assert.equal(parseEmbeddedImage("data:text/plain;base64,AAAA"), null);
  assert.equal(parseEmbeddedImage("hello"), null);
  assert.equal(parseEmbeddedImage(null), null);
  assert.equal(parseEmbeddedImage({ url: dataUrl() }), null);
});

test("embedded image: summary and tree/bar preview use MIME + estimated size", () => {
  assert.equal(embeddedImageSummary(dataUrl()), "[image/jpeg · 2.9 KB]");
  assert.equal(preview(dataUrl()), "[image/jpeg · 2.9 KB]");
  assert.equal(preview("hello"), '"hello"');
  const entry = {
    index: 0,
    kind: "value" as const,
    value: { image: dataUrl() },
    raw: "{}",
    text: "{}",
    size: 1,
    textChars: 2,
    textTruncated: false,
  };
  const selected = readSelection(entry, JSON.stringify(["image"]), 0);
  assert.equal(selected?.preview, "[image/jpeg · 2.9 KB]");
  assert.equal(selected?.value, dataUrl());
});

test("embedded image: bytes decode only for explicit save and malformed base64 fails closed", () => {
  assert.deepEqual(
    Array.from(embeddedImageBytes("data:image/png;base64,iVBORw0KGgo=") ?? []),
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  );
  assert.equal(embeddedImageBytes("data:image/png;base64,not-base64"), null);
  assert.equal(embeddedImageBytes("data:image/svg+xml;base64,AAAA"), null);
  assert.equal(embeddedImageBytes(null), null);
});

test("embedded media: audio and video data URLs use shared media metadata", () => {
  assert.deepEqual(parseEmbeddedMedia(dataUrl("audio/wav")), {
    kind: "audio",
    mime: "audio/wav",
    extension: "wav",
    supported: true,
    bytes: 3_000,
  });
  assert.deepEqual(parseEmbeddedMedia(dataUrl("audio/mpeg")), {
    kind: "audio",
    mime: "audio/mpeg",
    extension: "mp3",
    supported: true,
    bytes: 3_000,
  });
  assert.equal(parseEmbeddedMedia(dataUrl("video/mp4"))?.extension, "mp4");
  assert.equal(parseEmbeddedMedia(dataUrl("video/webm"))?.kind, "video");
  assert.equal(parseEmbeddedMedia(dataUrl("audio/x-wav"))?.mime, "audio/wav");
  assert.equal(parseEmbeddedImage(dataUrl("audio/wav")), null);
  assert.equal(parseEmbeddedMedia(dataUrl("image/svg+xml")), null);
  assert.equal(embeddedMediaSummary(dataUrl("audio/wav")), "[audio/wav · 2.9 KB]");
  assert.equal(preview(dataUrl("audio/wav")), "[audio/wav · 2.9 KB]");
  assert.deepEqual(
    Array.from(embeddedMediaBytes("data:audio/wav;base64,UklGRg==") ?? []),
    [0x52, 0x49, 0x46, 0x46],
  );
  assert.equal(embeddedMediaBytes(dataUrl("audio/wav", "not-base64")), null);
});
