import { $t } from "../../i18n/i18nConfig.ts";
import { useMemo, useState, type RefObject } from "react";
import type { EmbeddedImageInfo } from "@/common/embeddedImage";
import { chunkText, formatBytes, type ValueText } from "./entryFormat.ts";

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
  /** Parsed data URL info when the selected leaf is an inline raster image. */
  image: EmbeddedImageInfo | null;
  imageUrl: string | null;
  /** Save the selected inline image through the shared host dialog; null when unavailable. */
  onSaveImage?: (() => void) | null;
  /** Last Save As result for the selected image, shown inline in the meta row. */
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
 * reading a multi-megabyte value in a 200px strip is not reading. A base64 image leaf gets an
 * Image/Raw view switch; Image renders the picture and Raw keeps the full data URL readable.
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
  image,
  imageUrl,
  onSaveImage,
  saveNotice,
  viewKey,
}: Props) {
  const [expanded, setExpanded] = useState(false);
  const chunks = useMemo(() => (panel ? chunkText(panel.text) : []), [panel]);
  const [view, setView] = useState<{ key: string; mode: "image" | "raw" }>({
    key: "",
    mode: "image",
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
  const mode = image && view.key === viewKey ? view.mode : "image";
  const original = zoom.key === viewKey && zoom.original;
  const loaded =
    imageState.key === viewKey ? imageState : { key: viewKey, status: "loading" as const };
  const showImage = !!image && !!imageUrl && mode === "image";
  const dimensions =
    loaded.status === "loaded" && loaded.width && loaded.height
      ? ` · ${loaded.width}×${loaded.height}`
      : "";

  return (
    <div className={`jsonl-valuebar${open ? " jsonl-valuebar--open" : ""}`}>
      <button
        ref={toggleRef}
        type="button"
        className="jsonl-valuebar__toggle"
        aria-expanded={open}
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
        <span
          className={`codicon ${open ? "codicon-chevron-down" : "codicon-chevron-up"}`}
          aria-hidden="true"
        />
      </button>
      {open && panel && (
        <div className={`jsonl-valuebar__body${expanded ? " jsonl-valuebar__body--expanded" : ""}`}>
          <div className="jsonl-valuebar__meta">
            {image && (
              <div
                className="jsonl-valuebar__views"
                role="tablist"
                aria-label={$t("jsonl.imageViewTabs")}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "image"}
                  className={`jsonl-valuebar__view${mode === "image" ? " jsonl-valuebar__view--active" : ""}`}
                  onClick={() => setView({ key: viewKey, mode: "image" })}
                >
                  {$t("jsonl.imageTab")}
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
            {image && (
              <span className="jsonl-valuebar__image-meta">
                {image.mime}
                {dimensions} · {formatBytes(image.bytes)}
              </span>
            )}
            {notice && <span className="jsonl-valuebar__notice">{notice}</span>}
            {image && onSaveImage && (
              <button type="button" className="jsonl-valuebar__save" onClick={onSaveImage}>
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
          {showImage ? (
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
                    src={imageUrl}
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
