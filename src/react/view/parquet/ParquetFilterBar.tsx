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
  /** Column preselected by a header funnel click. */
  initialColumn?: string;
  autoFocus?: boolean;
  /** Rows kept by the page filter, and rows loaded on this page before filtering. */
  shownRows: number;
  totalRows: number;
  onChange: (filters: ParquetColumnFilter[]) => void;
}

/**
 * Page-local column filter bar. It deliberately says "this page": file paging stays untouched,
 * and the footer continues to describe the file rows that were loaded.
 */
export default function ParquetFilterBar({
  columns,
  filters,
  initialColumn,
  autoFocus = false,
  shownRows,
  totalRows,
  onChange,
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
    <div className="parquet-viewer__filterbar" role="search" aria-label={$t("parquet.pageFilter")}>
      <span className="parquet-viewer__filter-label">
        <span className="codicon codicon-list-filter" aria-hidden="true" />
        {$t("parquet.pageFilter")}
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
        <span className="parquet-viewer__filter-count" role="status">
          {$t("parquet.filterShowing", {
            shown: shownRows.toLocaleString(),
            total: totalRows.toLocaleString(),
          })}
        </span>
      )}
    </div>
  );
}
