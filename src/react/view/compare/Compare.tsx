import { CheckOutlined, CopyOutlined } from "@ant-design/icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ParquetColumnDiff,
  ParquetCompare,
  ParquetComparePayload,
  ParquetCompareState,
} from "@/common/parquetCompareTypes";
import { $t } from "../../i18n/i18nConfig.ts";
import { RequestGuard } from "../../util/requestGuard.ts";
import { handler } from "../../util/vscode.ts";
import "./Compare.less";

/** Findings first, stillness last: the reader opened this panel to see what moved. */
const GROUP_ORDER: ParquetCompareState[] = [
  "added",
  "removed",
  "type-changed",
  "changed",
  "uncomparable",
  "same",
];

const STATE_LABEL: Record<ParquetCompareState, string> = {
  same: "compare.stateSame",
  changed: "compare.stateChanged",
  added: "compare.stateAdded",
  removed: "compare.stateRemoved",
  "type-changed": "compare.stateTypeChanged",
  uncomparable: "compare.stateUncomparable",
};

/**
 * A percentage with enough significant digits to distinguish footer-stat differences. Six
 * significant digits keeps ordinary shares tidy (1%, 0.0999%) while a changed row can never be
 * hidden behind two identical rounded numbers; the delta is printed separately as well.
 */
function formatPercentPoints(percent: number): string {
  if (!Number.isFinite(percent)) return "–";
  if (percent === 0) return "0%";
  const significant = 6;
  const magnitude = Math.floor(Math.log10(Math.abs(percent)));
  const decimals = Math.max(0, significant - 1 - magnitude);
  const body =
    decimals > 20
      ? percent.toExponential(significant - 1).replace(/\.?0+e/, "e")
      : percent
          .toFixed(decimals)
          .replace(/(\.\d*?)0+$/, "$1")
          .replace(/\.$/, "");
  return `${body === "-0" ? "0" : body}%`;
}

function percentOf(ratio: number | undefined): string {
  if (ratio === undefined) return "–";
  return formatPercentPoints(ratio * 100);
}

function rangeOf(min: string | undefined, max: string | undefined): string {
  if (min === undefined || max === undefined) return "–";
  return `${min} … ${max}`;
}

/** Percentage points, signed: a null share moving 2 points is the finding, not the ratio itself. */
function deltaOf(delta: number | undefined): string {
  if (delta === undefined || delta === 0) return "";
  const points = delta * 100;
  if (points === 0) return "";
  return `${points > 0 ? "+" : ""}${formatPercentPoints(points)}`;
}

function typeCell(column: ParquetColumnDiff): string {
  if (column.state === "added" || column.state === "removed") {
    return column.right?.type ?? column.left?.type ?? "–";
  }
  if (column.state === "type-changed") {
    return `${column.left?.type ?? "?"} → ${column.right?.type ?? "?"}`;
  }
  return column.right?.type ?? "–";
}

/** Prefer the exact footer count; the percentage is extra precision, not a replacement. */
function nullSideOf(profile: ParquetColumnDiff["left"]): string {
  if (!profile) return "–";
  const count = profile.nullCount === undefined ? undefined : profile.nullCount.toLocaleString();
  const percent = profile.nullRatio === undefined ? undefined : percentOf(profile.nullRatio);
  if (count !== undefined && percent !== undefined) return `${count} (${percent})`;
  return count ?? percent ?? "–";
}

function nullCell(column: ParquetColumnDiff): string {
  const left = nullSideOf(column.left);
  const right = nullSideOf(column.right);
  const delta = deltaOf(column.nullRatioDelta);
  return `${left} → ${right}${delta ? ` (${delta})` : ""}`;
}

function rangeCell(column: ParquetColumnDiff): string {
  return `${rangeOf(column.left?.min, column.left?.max)} → ${rangeOf(column.right?.min, column.right?.max)}`;
}

/** One tab-separated line per column: the full values, not whatever the viewport wrapped. */
function rowText(column: ParquetColumnDiff): string {
  return [column.name, typeCell(column), nullCell(column), rangeCell(column)].join("\t");
}

function signed(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toLocaleString()}`;
}

export default function Compare() {
  const [compare, setCompare] = useState<ParquetCompare | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [copiedName, setCopiedName] = useState<string | null>(null);
  const request = useRef(new RequestGuard());
  const copyTimer = useRef(0);

  useEffect(() => {
    handler.on("compareData", (payload: ParquetComparePayload | undefined) => {
      if (!payload || !request.current.isCurrent(payload.requestId)) return;
      if (payload.compare) {
        setCompare(payload.compare);
        setError(null);
        return;
      }
      setError(
        $t(payload.failedSide === "right" ? "compare.errorRight" : "compare.errorLeft", {
          message: payload.error ?? "",
        }),
      );
    });
    handler.emit("compareReload", { requestId: request.current.issue() });
  }, []);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const copyRow = useCallback(async (column: ParquetColumnDiff) => {
    try {
      await navigator.clipboard.writeText(rowText(column));
      setCopiedName(column.name);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedName(null), 1200);
    } catch {
      // clipboard unavailable; ignore
    }
  }, []);

  const groups = useMemo(() => {
    if (!compare) return [];
    return GROUP_ORDER.map((state) => ({
      state,
      rows: compare.columns.filter((column) => column.state === state),
    })).filter((group) => group.rows.length > 0 && (!onlyChanged || group.state !== "same"));
  }, [compare, onlyChanged]);

  if (error) {
    return (
      <main className="compare-view">
        <p className="compare-error" role="alert">
          {error}
        </p>
      </main>
    );
  }

  if (!compare) {
    return (
      <main className="compare-view">
        <p className="compare-note">{$t("common.loading")}</p>
      </main>
    );
  }

  return (
    <main className="compare-view">
      <header className="compare-header">
        <h1 className="compare-title">
          <span className="compare-file">{compare.left.fileName}</span>
          <span className="compare-arrow" aria-hidden="true">
            ↔
          </span>
          <span className="compare-file">{compare.right.fileName}</span>
        </h1>
        <p className="compare-counts">
          <span>
            {$t("compare.rows", { count: compare.left.rowCount.toLocaleString() })} →{" "}
            {$t("compare.rows", { count: compare.right.rowCount.toLocaleString() })}
          </span>
          {compare.rowCountDelta !== 0 && (
            <span className="compare-delta">
              {$t("compare.rowDelta", { delta: signed(compare.rowCountDelta) })}
            </span>
          )}
        </p>
        <p className="compare-scope">{$t("compare.footerOnly")}</p>
        <label className="compare-toggle">
          <input
            type="checkbox"
            checked={onlyChanged}
            onChange={(event) => setOnlyChanged(event.target.checked)}
          />
          {$t("compare.onlyChanged")}
        </label>
      </header>

      <table className="compare-table">
        <thead>
          <tr>
            <th scope="col">{$t("compare.column")}</th>
            <th scope="col">{$t("compare.type")}</th>
            <th scope="col">{$t("compare.nullShare")}</th>
            <th scope="col">{$t("compare.range")}</th>
          </tr>
        </thead>
        {groups.map((group) => (
          <tbody key={group.state} className={`compare-group compare-group--${group.state}`}>
            {/* One heading row per finding, not one table per finding: three copies of the
                column headers on one screen is noise, not structure. */}
            <tr className="compare-group-head">
              <th scope="colgroup" colSpan={4} className="compare-group-title">
                {$t(STATE_LABEL[group.state])}
                <span className="compare-group-count">{group.rows.length}</span>
              </th>
            </tr>
            {group.rows.map((column) => {
              const type = typeCell(column);
              const nulls = nullCell(column);
              const range = rangeCell(column);
              const copied = copiedName === column.name;
              return (
                <tr
                  key={column.name}
                  className={`compare-row compare-row--${column.state}`}
                  data-state={column.state}
                >
                  <td className="compare-name" title={column.name}>
                    <div className="compare-name__line">
                      <span className="compare-name__text">{column.name}</span>
                      <button
                        type="button"
                        className="compare-copy"
                        aria-label={`${$t("parquet.copyValue")}: ${column.name}`}
                        title={`${$t("parquet.copyValue")}: ${column.name}`}
                        onClick={() => void copyRow(column)}
                      >
                        {copied ? (
                          <CheckOutlined aria-hidden="true" />
                        ) : (
                          <CopyOutlined aria-hidden="true" />
                        )}
                      </button>
                    </div>
                  </td>
                  <td className="compare-type" title={type}>
                    {type}
                  </td>
                  <td className="compare-null" title={nulls}>
                    {nulls}
                  </td>
                  <td className="compare-range" title={range}>
                    {range}
                  </td>
                </tr>
              );
            })}
          </tbody>
        ))}
      </table>
      <p className="compare-copy-live" role="status" aria-live="polite">
        {copiedName ? $t("common.copied") : ""}
      </p>
    </main>
  );
}
