import { memo } from "react";
import { $t } from "../../i18n/i18nConfig.ts";
import type { ParquetInspection, ParquetSelection } from "./useParquetInspection";

interface ParquetInspectorProps {
  inspected: ParquetSelection | null;
  inspection: ParquetInspection;
  hasRows: boolean;
  copied: boolean;
  onCopy: (text: string) => void;
  onClear: () => void;
}

/**
 * The bottom selection bar: a one-line summary, Copy and Close, plus the settled announcement.
 * The expanded detail panel is a separate in-flow sibling (ParquetDetailPanel); clicking the
 * summary toggles it, and the bar stays visible when the panel is collapsed.
 */
const ParquetInspector = memo(function ParquetInspector({
  inspected,
  inspection,
  hasRows,
  copied,
  onCopy,
  onClear,
}: ParquetInspectorProps) {
  return (
    <>
      {/* One announcement per settled selection. The visible bar updates on every arrow key,
          and aria-live on it queued a message per keystroke. */}
      <span className="parquet-viewer__sr-only" role="status" aria-live="polite">
        {inspected ? inspection.announcement : ""}
      </span>

      <div className="parquet-viewer__selection">
        {hasRows && inspected ? (
          <>
            <span className="parquet-viewer__selection-label">
              {inspected.column} · row {inspected.row + 1}
            </span>
            <button
              type="button"
              className="parquet-viewer__selection-value"
              aria-expanded={inspection.expanded}
              aria-label={$t("parquet.inspectExpand", { name: inspected.column })}
              onClick={inspection.toggleExpanded}
            >
              {inspection.text}
            </button>
            <button
              type="button"
              className="parquet-viewer__pager-btn"
              onClick={() => onCopy(inspection.fullText())}
              title={copied ? $t("common.copied") : $t("parquet.copyValue")}
              aria-label={copied ? $t("common.copied") : $t("parquet.copyValue")}
            >
              <span className={`codicon ${copied ? "codicon-check" : "codicon-copy"}`} />
            </button>
            <button
              type="button"
              className="parquet-viewer__pager-btn"
              onClick={onClear}
              title={$t("common.close")}
              aria-label={$t("common.close")}
            >
              <span className="codicon codicon-close" />
            </button>
          </>
        ) : hasRows ? (
          <span className="parquet-viewer__selection-hint">{$t("parquet.inspectHint")}</span>
        ) : null}
      </div>
    </>
  );
});

export default ParquetInspector;
