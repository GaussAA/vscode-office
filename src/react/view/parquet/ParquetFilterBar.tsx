import { useState } from "react";
import { $t } from "../../i18n/i18nConfig.ts";
import type { ParquetColumnInfo } from "@/common/parquetReader";
import {
  PARQUET_FILTER_OPERATORS,
  normalizeParquetFilters,
  type ParquetColumnFilter,
  type ParquetFilterOperator,
} from "./parquetPageFilter";

const OPERATOR_LABEL_KEYS: Record<ParquetFilterOperator, string> = {
  contains: "parquet.filterOpContains",
  equals: "parquet.filterOpEquals",
  notContains: "parquet.filterOpNotContains",
  empty: "parquet.filterOpEmpty",
  notEmpty: "parquet.filterOpNotEmpty",
};

interface ParquetFilterBarProps {
  columns: ParquetColumnInfo[];
  filters: ParquetColumnFilter[];
  scope: "page" | "file";
  /** True while the host scans the whole file for the current filters. */
  scanning?: boolean;
  /** Whole-file match count; null until a scan has answered. */
  fileCount?: number | null;
  fileCapped?: boolean;
  fileError?: string | null;
  /** Column preselected by a header funnel click. */
  initialColumn?: string;
  autoFocus?: boolean;
  /** Rows kept by the page filter, and rows loaded on this page before filtering. */
  shownRows: number;
  totalRows: number;
  onChange: (filters: ParquetColumnFilter[]) => void;
  onScopeChange: (scope: "page" | "file") => void;
}

/**
 * Column filter bar. The default scope filters the loaded page without touching paging; the
 * explicit whole-file scope asks the host to scan and then pages through original pages that
 * contain matches.
 */
export default function ParquetFilterBar({
  columns,
  filters,
  scope,
  scanning = false,
  fileCount = null,
  fileCapped = false,
  fileError = null,
  initialColumn,
  autoFocus = false,
  shownRows,
  totalRows,
  onChange,
  onScopeChange,
}: ParquetFilterBarProps) {
  const [selectedColumn, setSelectedColumn] = useState(() =>
    initialColumn && columns.some((candidate) => candidate.name === initialColumn)
      ? initialColumn
      : (columns[0]?.name ?? ""),
  );
  const [query, setQuery] = useState("");
  const [operator, setOperator] = useState<ParquetFilterOperator>("contains");
  const column = columns.some((candidate) => candidate.name === selectedColumn)
    ? selectedColumn
    : (columns[0]?.name ?? "");
  const needsQuery = operator !== "empty" && operator !== "notEmpty";

  const addFilter = () => {
    const trimmed = query.trim();
    if (!column || (needsQuery && !trimmed)) return;
    onChange(
      normalizeParquetFilters(
        [
          ...filters.filter((filter) => filter.column !== column),
          { column, query: needsQuery ? trimmed : "", operator },
        ],
        columns.map((candidate) => candidate.name),
      ),
    );
    setQuery("");
  };

  const removeFilter = (name: string) => {
    onChange(filters.filter((filter) => filter.column !== name));
  };

  return (
    <div className="parquet-viewer__filterbar" role="search" aria-label={$t("parquet.filterScope")}>
      <span className="parquet-viewer__filter-label">
        <span className="codicon codicon-list-filter" aria-hidden="true" />
        {$t("parquet.filterScope")}
      </span>
      <div
        className="parquet-viewer__filter-scope"
        role="group"
        aria-label={$t("parquet.filterScope")}
      >
        <button
          type="button"
          data-filter-scope="page"
          className={`parquet-viewer__filter-scope-btn${scope === "page" ? " parquet-viewer__filter-scope-btn--active" : ""}`}
          aria-pressed={scope === "page"}
          onClick={() => onScopeChange("page")}
        >
          {$t("parquet.filterScopePage")}
        </button>
        <button
          type="button"
          data-filter-scope="file"
          className={`parquet-viewer__filter-scope-btn${scope === "file" ? " parquet-viewer__filter-scope-btn--active" : ""}`}
          aria-pressed={scope === "file"}
          onClick={() => onScopeChange("file")}
        >
          {$t("parquet.filterScopeFile")}
        </button>
      </div>
      <select
        className="parquet-viewer__filter-column"
        aria-label={$t("parquet.filterColumn")}
        value={column}
        onChange={(event) => setSelectedColumn(event.target.value)}
      >
        {columns.map((candidate) => (
          <option key={candidate.name} value={candidate.name}>
            {candidate.name}
          </option>
        ))}
      </select>
      <select
        className="parquet-viewer__filter-operator"
        aria-label={$t("parquet.filterOperator")}
        value={operator}
        onChange={(event) => setOperator(event.target.value as ParquetFilterOperator)}
      >
        {PARQUET_FILTER_OPERATORS.map((candidate) => (
          <option key={candidate} value={candidate}>
            {$t(OPERATOR_LABEL_KEYS[candidate])}
          </option>
        ))}
      </select>
      {needsQuery && (
        <input
          className="parquet-viewer__filter-input"
          aria-label={$t("parquet.filterContains")}
          placeholder={$t("parquet.filterContains")}
          autoFocus={autoFocus}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            addFilter();
          }}
        />
      )}
      <button
        type="button"
        className="parquet-viewer__filter-add"
        onClick={addFilter}
        disabled={!column || (needsQuery && !query.trim())}
      >
        {$t("parquet.filterAdd")}
      </button>
      {filters.map((filter) => (
        <span key={filter.column} className="parquet-viewer__filter-chip">
          <span>
            {filter.column} · {$t(OPERATOR_LABEL_KEYS[filter.operator ?? "contains"])}
            {filter.query ? `: ${filter.query}` : ""}
          </span>
          <button
            type="button"
            className="parquet-viewer__filter-chip-remove"
            onClick={() => removeFilter(filter.column)}
            aria-label={$t("parquet.filterRemove", { name: filter.column })}
            title={$t("parquet.filterRemove", { name: filter.column })}
          >
            <span className="codicon codicon-close" aria-hidden="true" />
          </button>
        </span>
      ))}
      {filters.length > 0 && (
        <button type="button" className="parquet-viewer__filter-clear" onClick={() => onChange([])}>
          {$t("parquet.filterClear")}
        </button>
      )}
      {filters.length > 0 && scope === "page" && (
        <span
          className="parquet-viewer__filter-count parquet-viewer__filter-count--push"
          role="status"
        >
          {$t("parquet.filterShowing", {
            shown: shownRows.toLocaleString(),
            total: totalRows.toLocaleString(),
          })}
        </span>
      )}
      {filters.length > 0 && scope === "file" && (
        <span className="parquet-viewer__filter-summary">
          <span className="parquet-viewer__filter-count" role="status">
            {scanning
              ? $t("parquet.filterFileScanning")
              : fileError
                ? $t("parquet.filterFileError", { error: fileError })
                : fileCount !== null
                  ? $t("parquet.filterFileCount", { count: fileCount.toLocaleString() })
                  : $t("parquet.filterFileScanning")}
          </span>
          {!scanning && !fileError && fileCapped && fileCount !== null && (
            <span className="parquet-viewer__filter-count">
              {$t("parquet.filterFileCapped", { count: fileCount.toLocaleString() })}
            </span>
          )}
          {!scanning && !fileError && fileCount !== null && (
            <span className="parquet-viewer__filter-count">
              {$t("parquet.filterShowing", {
                shown: shownRows.toLocaleString(),
                total: totalRows.toLocaleString(),
              })}
            </span>
          )}
        </span>
      )}
    </div>
  );
}
