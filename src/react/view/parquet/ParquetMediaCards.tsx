import { useEffect, useRef, useState, type ReactNode } from "react";
import { $t } from "../../i18n/i18nConfig.ts";
import { MAX_MEDIA_PREVIEW_BYTES } from "@/common/mediaSaveTypes";
import {
  canPreviewMedia,
  candidateBytes,
  formatMediaSize,
  suggestMediaFileName,
  type MediaCandidate,
  type MediaKind,
} from "./parquetMedia.ts";

interface ParquetMediaCardsProps {
  media: MediaCandidate[];
  truncated: boolean;
  column: string;
  rowIndex: number;
  onSave: (candidate: MediaCandidate, fileName: string) => void;
}

interface MediaMeta {
  width?: number;
  height?: number;
  duration?: number;
}

const KIND_LABEL: Record<MediaKind, string> = {
  video: "mediaVideo",
  audio: "mediaAudio",
  image: "mediaImage",
};

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 2 : 1)} s`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * One media candidate. The bytes stay untouched until the reader activates this card; only then
 * is a Blob URL created, and it is revoked when this card unmounts (selection change, collapse,
 * or panel close). Video/audio are never auto-played.
 */
function MediaCard({
  candidate,
  column,
  rowIndex,
  onSave,
}: {
  candidate: MediaCandidate;
  column: string;
  rowIndex: number;
  onSave: (candidate: MediaCandidate, fileName: string) => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [meta, setMeta] = useState<MediaMeta>({});
  const [failed, setFailed] = useState(false);
  const [original, setOriginal] = useState(false);
  const urlRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    },
    [],
  );

  const activate = () => {
    if (url !== null || failed) return;
    try {
      const bytes = candidateBytes(candidate);
      if (!bytes) {
        setFailed(true);
        return;
      }
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      const next = URL.createObjectURL(new Blob([buffer], { type: candidate.mime }));
      urlRef.current = next;
      setUrl(next);
    } catch {
      setFailed(true);
    }
  };

  const duration = meta.duration !== undefined ? formatDuration(meta.duration) : "";
  const metaText = [
    candidate.path,
    candidate.mime,
    formatMediaSize(candidate.byteLength),
    meta.width && meta.height ? `${meta.width}×${meta.height}` : "",
    duration,
  ]
    .filter(Boolean)
    .join(" · ");
  const fileName = suggestMediaFileName(candidate, column, rowIndex);
  const kindLabel = $t(`parquet.${KIND_LABEL[candidate.kind]}`);
  const previewTooLarge = candidate.supported !== false && !canPreviewMedia(candidate.byteLength);
  const activateLabel =
    candidate.kind === "video"
      ? $t("parquet.mediaPlayVideo")
      : candidate.kind === "audio"
        ? $t("parquet.mediaPlayAudio")
        : $t("parquet.mediaViewImage");

  let stage: ReactNode;
  if (failed || candidate.supported === false || previewTooLarge) {
    stage = (
      <p className="parquet-viewer__media-error" role="alert">
        {previewTooLarge
          ? $t("parquet.mediaPreviewTooLarge", {
              max: String(MAX_MEDIA_PREVIEW_BYTES / 1024 / 1024),
            })
          : $t("parquet.mediaUnsupported")}
      </p>
    );
  } else if (url === null) {
    stage = (
      <button
        type="button"
        className="parquet-viewer__media-activate"
        onClick={activate}
        aria-label={`${activateLabel} — ${candidate.path}`}
      >
        <span
          className={`codicon codicon-file-media parquet-viewer__media-icon parquet-viewer__media-icon--${candidate.kind}`}
        />
        <span>{activateLabel}</span>
      </button>
    );
  } else if (candidate.kind === "image") {
    stage = (
      <button
        type="button"
        className="parquet-viewer__media-image-wrap"
        onClick={() => setOriginal((value) => !value)}
        title={$t("parquet.mediaZoomHint")}
        aria-label={$t("parquet.mediaZoomHint")}
      >
        <img
          className={`parquet-viewer__media-image${original ? " parquet-viewer__media-image--original" : ""}`}
          src={url}
          alt={candidate.path}
          onLoad={(event) => {
            const image = event.currentTarget;
            setMeta({ width: image.naturalWidth, height: image.naturalHeight });
          }}
          onError={() => setFailed(true)}
        />
      </button>
    );
  } else if (candidate.kind === "audio") {
    stage = (
      <audio
        className="parquet-viewer__media-audio"
        controls
        preload="metadata"
        src={url}
        onLoadedMetadata={(event) => setMeta({ duration: event.currentTarget.duration })}
        onError={() => setFailed(true)}
      />
    );
  } else {
    stage = (
      <video
        className="parquet-viewer__media-video"
        controls
        preload="metadata"
        playsInline
        src={url}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          setMeta({ width: video.videoWidth, height: video.videoHeight, duration: video.duration });
        }}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <article className="parquet-viewer__media-card" data-media-kind={candidate.kind}>
      <header className="parquet-viewer__media-head">
        <span className="parquet-viewer__media-kind">{kindLabel}</span>
        <span className="parquet-viewer__media-meta">{metaText}</span>
        <button
          type="button"
          className="parquet-viewer__pager-btn parquet-viewer__pager-btn--text parquet-viewer__media-save"
          onClick={() => onSave(candidate, fileName)}
        >
          {$t("parquet.mediaSaveAs")}
        </button>
      </header>
      <div className="parquet-viewer__media-stage">{stage}</div>
    </article>
  );
}

/** Media cards docked at the top of the expanded value panel; one card per media candidate. */
export default function ParquetMediaCards({
  media,
  truncated,
  column,
  rowIndex,
  onSave,
}: ParquetMediaCardsProps) {
  if (media.length === 0) return null;
  return (
    <section className="parquet-viewer__media-list" aria-label={$t("parquet.mediaSection")}>
      {media.map((candidate, index) => (
        <MediaCard
          key={`${rowIndex}:${column}:${candidate.path}:${index}`}
          candidate={candidate}
          column={column}
          rowIndex={rowIndex}
          onSave={onSave}
        />
      ))}
      {truncated && (
        <p className="parquet-viewer__media-more">
          {$t("parquet.mediaMore", { count: String(media.length) })}
        </p>
      )}
    </section>
  );
}
