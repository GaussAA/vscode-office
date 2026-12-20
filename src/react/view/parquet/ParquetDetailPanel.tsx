import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { $t } from "../../i18n/i18nConfig.ts";
import {
  DETAIL_HEIGHT_DEFAULT,
  DETAIL_HEIGHT_MAX,
  DETAIL_HEIGHT_MIN,
  DETAIL_MEDIA_RATIO_DEFAULT,
  DETAIL_NARROW_MAX_WIDTH,
  DETAIL_TABLE_MIN_HEIGHT,
  clampDetailHeight,
  clampDetailMediaRatio,
} from "./parquetLayout";
import {
  INSPECT_PREVIEW_LIMIT,
  type ParquetInspection,
  type ParquetSelection,
} from "./useParquetInspection";
import ParquetMediaCards from "./ParquetMediaCards.tsx";
import type { MediaCandidate } from "./parquetMedia.ts";
import MarkdownView from "./MarkdownView.tsx";

interface ParquetDetailPanelProps {
  inspected: ParquetSelection | null;
  inspection: ParquetInspection;
  onCopy: (text: string) => void;
  onClose: () => void;
  onSaveMedia: (candidate: MediaCandidate, fileName: string) => void;
  detailHeight: number;
  onDetailHeightChange: (ratio: number) => void;
  mediaRatio: number;
  onMediaRatioChange: (ratio: number) => void;
}

type Drag =
  | {
      kind: "height";
      pointerId: number;
      startY: number;
      startHeight: number;
      latestRatio: number;
    }
  | {
      kind: "media";
      pointerId: number;
      startX: number;
      startRatio: number;
      startWidth: number;
      latestRatio: number;
    };

function useNarrowDetail(): boolean {
  const [narrow, setNarrow] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia(`(max-width: ${DETAIL_NARROW_MAX_WIDTH}px)`).matches;
  });
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(`(max-width: ${DETAIL_NARROW_MAX_WIDTH}px)`);
    const update = () => setNarrow(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}

/**
 * The expanded value reader. It sits in normal document flow between the table and the bottom
 * bar, so opening or dragging its top edge shrinks the table viewport instead of covering rows.
 * A value with media gets a header plus left media cards / right text panes; ordinary values
 * keep a single full-width text pane. Both handles are keyboard operable and persist their ratios
 * through the caller (per-file UI state).
 */
const ParquetDetailPanel = memo(function ParquetDetailPanel({
  inspected,
  inspection,
  onCopy,
  onClose,
  onSaveMedia,
  detailHeight,
  onDetailHeightChange,
  mediaRatio,
  onMediaRatioChange,
}: ParquetDetailPanelProps) {
  const narrow = useNarrowDetail();
  const sectionRef = useRef<HTMLElement | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const [dragHeight, setDragHeight] = useState<number | null>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const selectionKey = inspected ? `${inspected.row}:${inspected.column}` : "";
  const [tabState, setTabState] = useState<{ key: string; tab: "media" | "text" }>({
    key: "",
    tab: "media",
  });
  const activeTab = tabState.key === selectionKey ? tabState.tab : "media";

  const maxHeightRatio = useCallback((): number => {
    const contentHeight = sectionRef.current?.parentElement?.clientHeight ?? 0;
    const viewport = window.innerHeight || document.documentElement.clientHeight || 1;
    if (contentHeight <= 0) return DETAIL_HEIGHT_MAX;
    const fit = (contentHeight - DETAIL_TABLE_MIN_HEIGHT) / viewport;
    return Math.max(DETAIL_HEIGHT_MIN, Math.min(DETAIL_HEIGHT_MAX, fit));
  }, []);

  const boundHeight = useCallback(
    (ratio: number) => Math.min(maxHeightRatio(), clampDetailHeight(ratio)),
    [maxHeightRatio],
  );

  const beginHeightDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const startHeight =
      sectionRef.current?.getBoundingClientRect().height ??
      detailHeight * (window.innerHeight || 1);
    dragRef.current = {
      kind: "height",
      pointerId: event.pointerId,
      startY: event.clientY,
      startHeight,
      latestRatio: detailHeight,
    };
    setDragHeight(detailHeight);
  };

  const moveHeightDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "height" || drag.pointerId !== event.pointerId) return;
    const viewport = window.innerHeight || document.documentElement.clientHeight || 1;
    const next = boundHeight((drag.startHeight + (drag.startY - event.clientY)) / viewport);
    drag.latestRatio = next;
    setDragHeight(next);
  };

  const endHeightDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "height" || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragHeight(null);
    onDetailHeightChange(drag.latestRatio);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const beginMediaDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const split = splitRef.current;
    if (!split || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      kind: "media",
      pointerId: event.pointerId,
      startX: event.clientX,
      startRatio: mediaRatio,
      startWidth: split.getBoundingClientRect().width || 1,
      latestRatio: mediaRatio,
    };
    setDragRatio(mediaRatio);
  };

  const moveMediaDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "media" || drag.pointerId !== event.pointerId) return;
    const next = clampDetailMediaRatio(
      drag.startRatio + (event.clientX - drag.startX) / drag.startWidth,
    );
    drag.latestRatio = next;
    setDragRatio(next);
  };

  const endMediaDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.kind !== "media" || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragRatio(null);
    onMediaRatioChange(drag.latestRatio);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  if (!inspected || !inspection.expanded) return null;

  const shownHeight = dragHeight ?? detailHeight;
  const shownRatio = dragRatio ?? mediaRatio;
  const hasMedia = inspection.media.length > 0;
  const markdownActive =
    inspection.markdown && !inspection.raw && typeof inspected.value === "string";
  const textBody = markdownActive ? (
    <MarkdownView source={inspected.value as string} />
  ) : (
    <pre className="parquet-viewer__inspector-body">
      {inspection.tokens
        ? inspection.tokens.map((token, index) => (
            <span
              key={index}
              className={`parquet-viewer__json-token parquet-viewer__json-token--${token.type}`}
            >
              {token.text}
            </span>
          ))
        : inspection.size.shown}
      {inspection.size.truncated
        ? $t("parquet.cappedSuffix", { max: INSPECT_PREVIEW_LIMIT.toLocaleString() })
        : ""}
    </pre>
  );

  const mediaPane = hasMedia ? (
    <div
      className="parquet-viewer__detail-media"
      role={narrow ? "tabpanel" : undefined}
      aria-label={narrow ? $t("parquet.mediaSection") : undefined}
    >
      <ParquetMediaCards
        media={inspection.media}
        truncated={inspection.mediaTruncated}
        column={inspected.column}
        rowIndex={inspected.row}
        onSave={onSaveMedia}
      />
    </div>
  ) : null;

  const textPane = (
    <div
      className={`parquet-viewer__detail-text${hasMedia ? "" : " parquet-viewer__detail-text--single"}`}
      role={narrow && hasMedia ? "tabpanel" : undefined}
      aria-label={narrow && hasMedia ? $t("parquet.detailText") : undefined}
    >
      {textBody}
    </div>
  );

  return (
    <section
      ref={sectionRef}
      className="parquet-viewer__inspector parquet-viewer__detail"
      aria-label={inspected.column}
      style={{ height: `${shownHeight * 100}vh` }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
      }}
    >
      <div
        className="parquet-viewer__detail-resize parquet-viewer__detail-resize--height"
        role="separator"
        aria-orientation="horizontal"
        aria-label={$t("parquet.resizeDetailHeight")}
        aria-valuemin={Math.round(DETAIL_HEIGHT_MIN * 100)}
        aria-valuemax={Math.round(DETAIL_HEIGHT_MAX * 100)}
        aria-valuenow={Math.round(shownHeight * 100)}
        tabIndex={0}
        onPointerDown={beginHeightDrag}
        onPointerMove={moveHeightDrag}
        onPointerUp={endHeightDrag}
        onPointerCancel={endHeightDrag}
        onLostPointerCapture={endHeightDrag}
        onDoubleClick={() => onDetailHeightChange(boundHeight(DETAIL_HEIGHT_DEFAULT))}
        onKeyDown={(event) => {
          const step = event.shiftKey ? 0.08 : 0.02;
          let next: number | null = null;
          if (event.key === "ArrowUp") next = boundHeight(detailHeight + step);
          else if (event.key === "ArrowDown") next = boundHeight(detailHeight - step);
          else if (event.key === "Home") next = boundHeight(DETAIL_HEIGHT_MIN);
          else if (event.key === "End") next = boundHeight(DETAIL_HEIGHT_MAX);
          if (next !== null) {
            event.preventDefault();
            onDetailHeightChange(next);
          }
        }}
      />
      <header className="parquet-viewer__inspector-head">
        <span className="parquet-viewer__inspector-name">{inspected.column}</span>
        {inspection.type ? (
          <span className="parquet-viewer__inspector-type">{inspection.type}</span>
        ) : null}
        <span className="parquet-viewer__inspector-meta">
          {$t("parquet.inspectMeta", {
            row: (inspected.row + 1).toLocaleString(),
            chars: `${inspection.size.charsEstimated ? "≥" : ""}${inspection.size.chars.toLocaleString()}`,
            bytes: `${inspection.size.bytesEstimated ? "≥" : ""}${inspection.size.bytes.toLocaleString()}`,
          })}
        </span>
        <span className="parquet-viewer__inspector-actions">
          <button
            type="button"
            className="parquet-viewer__pager-btn parquet-viewer__pager-btn--text"
            aria-pressed={inspection.raw}
            onClick={inspection.toggleRaw}
          >
            {inspection.raw
              ? $t("parquet.inspectRaw")
              : inspection.markdown
                ? $t("parquet.inspectMarkdown")
                : $t("parquet.inspectFormatted")}
          </button>
          <button
            type="button"
            className="parquet-viewer__pager-btn"
            onClick={() => onCopy(inspection.fullText())}
            aria-label={$t("parquet.copyValue")}
          >
            <span className="codicon codicon-copy" />
          </button>
          <button
            type="button"
            className="parquet-viewer__pager-btn"
            onClick={onClose}
            aria-label={$t("parquet.inspectCollapse")}
          >
            <span className="codicon codicon-close" />
          </button>
        </span>
      </header>

      {hasMedia && narrow ? (
        <div className="parquet-viewer__detail-narrow">
          <div
            className="parquet-viewer__detail-tabs"
            role="tablist"
            aria-label={$t("parquet.detailTabs")}
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "media"}
              className={`parquet-viewer__detail-tab${activeTab === "media" ? " parquet-viewer__detail-tab--active" : ""}`}
              onClick={() => setTabState({ key: selectionKey, tab: "media" })}
            >
              {$t("parquet.mediaSection")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "text"}
              className={`parquet-viewer__detail-tab${activeTab === "text" ? " parquet-viewer__detail-tab--active" : ""}`}
              onClick={() => setTabState({ key: selectionKey, tab: "text" })}
            >
              {$t("parquet.detailText")}
            </button>
          </div>
          {activeTab === "media" ? mediaPane : textPane}
        </div>
      ) : hasMedia ? (
        <div
          ref={splitRef}
          className="parquet-viewer__detail-split"
          style={{ gridTemplateColumns: `${shownRatio}fr 6px ${1 - shownRatio}fr` }}
        >
          {mediaPane}
          <div
            className="parquet-viewer__detail-resize parquet-viewer__detail-resize--media"
            role="separator"
            aria-orientation="vertical"
            aria-label={$t("parquet.resizeMediaPane")}
            aria-valuemin={Math.round(0.3 * 100)}
            aria-valuemax={Math.round(0.7 * 100)}
            aria-valuenow={Math.round(shownRatio * 100)}
            tabIndex={0}
            onPointerDown={beginMediaDrag}
            onPointerMove={moveMediaDrag}
            onPointerUp={endMediaDrag}
            onPointerCancel={endMediaDrag}
            onLostPointerCapture={endMediaDrag}
            onDoubleClick={() => onMediaRatioChange(DETAIL_MEDIA_RATIO_DEFAULT)}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 0.08 : 0.02;
              let next: number | null = null;
              if (event.key === "ArrowLeft") next = clampDetailMediaRatio(mediaRatio - step);
              else if (event.key === "ArrowRight") next = clampDetailMediaRatio(mediaRatio + step);
              else if (event.key === "Home") next = clampDetailMediaRatio(0.3);
              else if (event.key === "End") next = clampDetailMediaRatio(0.7);
              if (next !== null) {
                event.preventDefault();
                onMediaRatioChange(next);
              }
            }}
          />
          {textPane}
        </div>
      ) : (
        textPane
      )}
    </section>
  );
});

export default ParquetDetailPanel;
