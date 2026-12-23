import { $t } from "../../i18n/i18nConfig.ts";
import { useEffect, useId, useMemo, useState, type RefObject } from "react";
import { embeddedMediaBytes, type EmbeddedMediaInfo } from "@/common/embeddedImage";
import { MAX_MEDIA_PREVIEW_BYTES } from "@/common/mediaSaveTypes";
import { chunkText, formatBytes, type ValueText } from "./entryFormat.ts";
import MarkdownContent from "../shared/MarkdownContent.tsx";
import { JSON_PREVIEW_LIMIT, tokenizeJson } from "../../util/jsonTokens.ts";

function EmbeddedMediaPlayer({
  dataUrl,
  mime,
  kind,
}: {
  dataUrl: string;
  mime: string;
  kind: "audio" | "video";
}) {
  const [url] = useState<string | null>(() => {
    const bytes = embeddedMediaBytes(dataUrl);
    if (!bytes) return null;
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    return URL.createObjectURL(new Blob([buffer], { type: mime }));
  });
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  if (!url) {
    return (
      <div className="jsonl-valuebar__image-error" role="alert">
        {$t("jsonl.imageLoadFailed")}
      </div>
    );
  }
  return kind === "audio" ? (
    <audio className="jsonl-valuebar__audio" controls src={url} />
  ) : (
    <video className="jsonl-valuebar__video" controls src={url} />
  );
}

interface Props {
  path: string;
  preview: string;
  typeLabel: string;
  /** Collapsed count: a string's length, or the opened panel's text length. */
  chars: number | null;
  open: boolean;
  panel: ValueText | null;
  /** Truncation fact to show above the text, if the value or the shipped line was cut. */
  notice?: string | null;
  toggleRef: RefObject<HTMLButtonElement | null>;
  onToggle: () => void;
  /** Parsed data URL info when the selected leaf is inline image/audio/video media. */
  media: EmbeddedMediaInfo | null;
  /** A parsed string that reads as Markdown; Formatted renders it, Raw keeps the source. */
  markdown: boolean;
  /** Pretty JSON for a container or JSON-looking string; null for every other value. */
  jsonText: ValueText | null;
  mediaUrl: string | null;
  /** Save the selected inline media through the shared host dialog; null when unavailable. */
  onSaveMedia?: (() => void) | null;
  /** Last Save As result for the selected media, shown inline in the meta row. */
  saveNotice?: string | null;
  /** Stable identity of the selected value; Image/Raw and zoom state reset when it changes. */
  viewKey: string;
}

/**
 * The docked selection bar under the tree. Presentational: the selection read model owns the
 * labels, and `EntryDetail` owns the keyboard and the open state.
 *
 * Since ADR-0030 this is the only full-text channel, so the body renders in chunks
 * (`content-visibility` skips what is outside the scrollport) and has its own expand toggle:
 * reading a multi-megabyte value in a 200px strip is not reading. A base64 media leaf gets a
 * Preview/Raw view switch; Preview renders the image/audio/video and Raw keeps the data URL.
 */
export default function EntryValuePanel({
  path,
  preview,
  typeLabel,
  chars,
  open,
  panel,
  notice,
  toggleRef,
  onToggle,
  media,
  markdown,
  jsonText,
  mediaUrl,
  onSaveMedia,
  saveNotice,
  viewKey,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const toggleId = useId();
  const bodyId = useId();
  const chunks = useMemo(() => (panel ? chunkText(panel.text) : []), [panel]);
  const [view, setView] = useState<{ key: string; mode: "preview" | "raw" }>({
    key: "",
    mode: "preview",
  });
  const [zoom, setZoom] = useState<{ key: string; original: boolean }>({
    key: "",
    original: false,
  });
  const [imageState, setImageState] = useState<{
    key: string;
    status: "loading" | "loaded" | "error";
    width?: number;
    height?: number;
  }>({ key: "", status: "loading" });
  const [markdownView, setMarkdownView] = useState<{
    key: string;
    mode: "formatted" | "raw";
  }>({ key: "", mode: "formatted" });
  const [jsonView, setJsonView] = useState<{
    key: string;
    mode: "formatted" | "raw";
  }>({ key: "", mode: "formatted" });
  const mode = media && view.key === viewKey ? view.mode : "preview";
  const markdownMode = markdown && markdownView.key === viewKey ? markdownView.mode : "formatted";
  const jsonMode =
    jsonText && jsonView.key === viewKey
      ? jsonView.mode
      : jsonText && jsonText.text.length <= JSON_PREVIEW_LIMIT
        ? "formatted"
        : "raw";
  const jsonTokens = useMemo(
    () =>
      jsonText && jsonMode === "formatted"
        ? tokenizeJson(jsonText.text, {
            preserveWhitespace: true,
            maxTokens: Number.POSITIVE_INFINITY,
            maxChars: JSON_PREVIEW_LIMIT,
          })
        : null,
    [jsonMode, jsonText],
  );
  const original = zoom.key === viewKey && zoom.original;
  const loaded =
    imageState.key === viewKey ? imageState : { key: viewKey, status: "loading" as const };
  const showMedia =
    !!media && !!mediaUrl && media.bytes <= MAX_MEDIA_PREVIEW_BYTES && mode === "preview";
  const previewMedia = showMedia ? media : null;
  const dimensions =
    loaded.status === "loaded" && loaded.width && loaded.height
      ? ` · ${loaded.width}×${loaded.height}`
      : "";

  return (
    <div className={`jsonl-valuebar${open ? " jsonl-valuebar--open" : ""}`}>
      <button
        ref={toggleRef}
        id={toggleId}
        type="button"
        className="jsonl-valuebar__toggle"
        aria-expanded={open}
        aria-controls={open && panel ? bodyId : undefined}
        aria-label={open ? $t("jsonl.hideValue") : $t("jsonl.showValue")}
        onClick={onToggle}
        title={open ? $t("jsonl.hideValue") : $t("jsonl.showValue")}
      >
        <span className="jsonl-valuebar__path">{path}</span>
        <span className="jsonl-valuebar__preview">{preview || "—"}</span>
        {chars !== null && chars !== 1 && (
          <span className="jsonl-valuebar__count">
            {typeLabel} · {$t("jsonl.valueChars", { count: chars.toLocaleString() })}
          </span>
        )}
        {/* A visible, focusable name for the full-value entry point: the chevron alone was
            too quiet to find. The whole row stays the same single toggle button. */}
        <span className="jsonl-valuebar__toggle-label" aria-hidden="true">
          {open ? $t("jsonl.hideValue") : $t("jsonl.showValue")}
        </span>
        <span
          className={`codicon ${open ? "codicon-chevron-down" : "codicon-chevron-up"}`}
          aria-hidden="true"
        />
      </button>
      {open && panel && (
        <div
          id={bodyId}
          role="region"
          aria-labelledby={toggleId}
          className={`jsonl-valuebar__body${expanded ? " jsonl-valuebar__body--expanded" : ""}`}
        >
          <div className="jsonl-valuebar__meta">
            {media && (
              <div
                className="jsonl-valuebar__views"
                role="tablist"
                aria-label={
                  media.kind === "image" ? $t("jsonl.imageViewTabs") : $t("parquet.mediaSection")
                }
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "preview"}
                  className={`jsonl-valuebar__view${mode === "preview" ? " jsonl-valuebar__view--active" : ""}`}
                  onClick={() => setView({ key: viewKey, mode: "preview" })}
                >
                  {media.kind === "image" ? $t("jsonl.imageTab") : $t("parquet.mediaSection")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "raw"}
                  className={`jsonl-valuebar__view${mode === "raw" ? " jsonl-valuebar__view--active" : ""}`}
                  onClick={() => setView({ key: viewKey, mode: "raw" })}
                >
                  {$t("jsonl.raw")}
                </button>
              </div>
            )}
            {media && (
              <span className="jsonl-valuebar__image-meta">
                {media.mime}
                {media.kind === "image" ? dimensions : ""} · {formatBytes(media.bytes)}
              </span>
            )}
            {media && media.bytes > MAX_MEDIA_PREVIEW_BYTES && (
              <span className="jsonl-valuebar__notice">
                {$t("parquet.mediaPreviewTooLarge", {
                  max: String(MAX_MEDIA_PREVIEW_BYTES / 1024 / 1024),
                })}
              </span>
            )}
            {markdown && (
              <div
                className="jsonl-valuebar__views"
                role="tablist"
                aria-label={$t("parquet.inspectMarkdown")}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={markdownMode === "formatted"}
                  className={`jsonl-valuebar__view${markdownMode === "formatted" ? " jsonl-valuebar__view--active" : ""}`}
                  onClick={() => setMarkdownView({ key: viewKey, mode: "formatted" })}
                >
                  {$t("parquet.inspectMarkdown")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={markdownMode === "raw"}
                  className={`jsonl-valuebar__view${markdownMode === "raw" ? " jsonl-valuebar__view--active" : ""}`}
                  onClick={() => setMarkdownView({ key: viewKey, mode: "raw" })}
                >
                  {$t("jsonl.raw")}
                </button>
              </div>
            )}
            {jsonText && (
              <div
                className="jsonl-valuebar__views"
                role="tablist"
                aria-label={$t("parquet.inspectFormatted")}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={jsonMode === "formatted"}
                  className={`jsonl-valuebar__view${jsonMode === "formatted" ? " jsonl-valuebar__view--active" : ""}`}
                  onClick={() => setJsonView({ key: viewKey, mode: "formatted" })}
                >
                  {$t("parquet.inspectFormatted")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={jsonMode === "raw"}
                  className={`jsonl-valuebar__view${jsonMode === "raw" ? " jsonl-valuebar__view--active" : ""}`}
                  onClick={() => setJsonView({ key: viewKey, mode: "raw" })}
                >
                  {$t("jsonl.raw")}
                </button>
              </div>
            )}
            {notice && <span className="jsonl-valuebar__notice">{notice}</span>}
            {media && onSaveMedia && (
              <button type="button" className="jsonl-valuebar__save" onClick={onSaveMedia}>
                {$t("jsonl.saveImage")}
              </button>
            )}
            {saveNotice && (
              <span className="jsonl-valuebar__notice" role="status">
                {saveNotice}
              </span>
            )}
            <button
              type="button"
              className="jsonl-valuebar__expand"
              aria-expanded={expanded}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? $t("jsonl.shrinkValue") : $t("jsonl.expandValue")}
            </button>
          </div>
          {previewMedia ? (
            previewMedia.kind === "image" ? (
              <div className="jsonl-valuebar__image-wrap">
                {loaded.status === "error" ? (
                  <div className="jsonl-valuebar__image-error" role="alert">
                    {$t("jsonl.imageLoadFailed")}
                  </div>
                ) : (
                  <button
                    type="button"
                    className="jsonl-valuebar__image-stage"
                    onClick={() => setZoom({ key: viewKey, original: !original })}
                    aria-label={$t("jsonl.imageZoomHint")}
                    title={$t("jsonl.imageZoomHint")}
                  >
                    <img
                      className={`jsonl-valuebar__image${original ? " jsonl-valuebar__image--original" : ""}`}
                      src={mediaUrl ?? undefined}
                      alt={path}
                      onLoad={(event) =>
                        setImageState({
                          key: viewKey,
                          status: "loaded",
                          width: event.currentTarget.naturalWidth,
                          height: event.currentTarget.naturalHeight,
                        })
                      }
                      onError={() => setImageState({ key: viewKey, status: "error" })}
                    />
                  </button>
                )}
              </div>
            ) : previewMedia.kind === "audio" ? (
              <div className="jsonl-valuebar__media-wrap">
                <EmbeddedMediaPlayer
                  key={viewKey}
                  dataUrl={mediaUrl ?? ""}
                  mime={previewMedia.mime}
                  kind="audio"
                />
              </div>
            ) : (
              <div className="jsonl-valuebar__media-wrap">
                <EmbeddedMediaPlayer
                  key={viewKey}
                  dataUrl={mediaUrl ?? ""}
                  mime={previewMedia.mime}
                  kind="video"
                />
              </div>
            )
          ) : jsonText && jsonMode === "formatted" && jsonTokens ? (
            <div className="jsonl-valuebar__scroll" tabIndex={0}>
              {jsonTokens.map((token, tokenIndex) => (
                <span
                  key={tokenIndex}
                  className={`jsonl-valuebar__json-token jsonl-valuebar__json-token--${token.type}`}
                >
                  {token.text}
                </span>
              ))}
            </div>
          ) : markdown && markdownMode === "formatted" ? (
            <MarkdownContent
              source={panel.text}
              className="jsonl-valuebar__markdown"
              noteClassName="jsonl-valuebar__markdown-note"
              bodyClassName="jsonl-valuebar__markdown-body"
              fallbackClassName="jsonl-valuebar__scroll"
              imageLinkClass="jsonl-valuebar__markdown-image-link"
            />
          ) : (
            <div className="jsonl-valuebar__scroll" tabIndex={0}>
              {chunks.map((chunk, index) => (
                <div className="jsonl-valuebar__chunk" key={index}>
                  {chunk}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
