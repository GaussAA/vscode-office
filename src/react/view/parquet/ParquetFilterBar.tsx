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
  /** True while the host scans the whole file for the current rules. */
  scanning?: boolean;
  /** Whole-file match count; null until a scan has answered. */
  fileCount?: number | null;
  fileCapped?: boolean;
  fileError?: string | null;
  /** Column preselected by a header funnel click. */
  initialColumn?: string;
  autoFocus?: boolean;
  onChange: (filters: ParquetColumnFilter[]) => void;
  onClose: () => void;
}

/**
 * Advanced Filter rules for Find in data. It is opened on demand (top-bar rules button or a
 * column header funnel), always scans the whole file, and never owns a page/file scope switch.
 * Rules and the main query both stay transient; clearing the switch discards them.
 */
export default function ParquetFilterBar({
  columns,
  filters,
  scanning = false,
  fileCount = null,
  fileCapped = false,
  fileError = null,
  initialColumn,
  autoFocus = false,
  onChange,
  onClose,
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
    <div
      id="parquet-filter-rules"
      className="parquet-viewer__filterbar"
      role="search"
      aria-label={$t("parquet.filterRules")}
    >
      <span className="parquet-viewer__filter-label" title={$t("parquet.filterRulesHint")}>
        <span className="codicon codicon-list-filter" aria-hidden="true" />
        {$t("parquet.filterRules")}
      </span>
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
      {filters.length > 0 && (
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
        </span>
      )}
      <button
        type="button"
        className="parquet-viewer__filter-close"
        onClick={onClose}
        aria-label={$t("common.close")}
        title={$t("common.close")}
      >
        <span className="codicon codicon-close" aria-hidden="true" />
      </button>
    </div>
  );
}
