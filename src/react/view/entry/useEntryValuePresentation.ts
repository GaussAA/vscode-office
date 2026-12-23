import { useMemo } from "react";
import type { JsonlEntryDetail } from "../../../common/jsonlTypes.ts";
import { parseEmbeddedMedia } from "../../../common/embeddedImage.ts";
import { looksLikeMarkdown } from "@/common/markdownDetect";
import { VALUE_PANEL_MAX_CHARS } from "../../../common/recordConstants.ts";
import { $t } from "../../i18n/i18nConfig.ts";
import { fullValueText } from "./entryFormat.ts";
import { collapsedChars, readPanel, readSelection } from "./entrySelection.ts";
import { JSON_CONTAINER_PARSE_MAX_CHARS } from "../../util/jsonTokens.ts";
import { isRawJsonNumber, parseJsonLossless } from "@/common/losslessJson";

interface UseEntryValuePresentationOptions {
  entry: JsonlEntryDetail | null;
  activeKey: string | null;
  index: number;
  entryLabel?: string;
  valueOpen: boolean;
}

/**
 * Pure presentation model for the selected value: media/Markdown/JSON classification, the
 * bounded panel text, character count and truncation notice. EntryDetail keeps the panel's
 * open state and renders this model.
 */
export function useEntryValuePresentation({
  entry,
  activeKey,
  index,
  entryLabel,
  valueOpen,
}: UseEntryValuePresentationOptions) {
  const selection = useMemo(
    () => readSelection(entry, activeKey, index, entryLabel),
    [entry, activeKey, index, entryLabel],
  );
  const media =
    selection && typeof selection.value === "string" ? parseEmbeddedMedia(selection.value) : null;
  const markdown =
    selection?.source === "value" &&
    typeof selection.value === "string" &&
    !media &&
    looksLikeMarkdown(selection.value);
  const jsonValue = useMemo(() => {
    if (selection?.source !== "value" || media || markdown) return null;
    const value = selection.value;
    if (value && typeof value === "object" && !isRawJsonNumber(value)) return value;
    if (typeof value !== "string" || value.length > JSON_CONTAINER_PARSE_MAX_CHARS) {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try {
      const parsed = parseJsonLossless(trimmed);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }, [media, markdown, selection]);
  const selectionKey = selection ? `${index}:${selection.source}:${selection.panelPath}` : "";
  const panelText = useMemo(
    () => (valueOpen && selection ? readPanel(selection) : null),
    [valueOpen, selection],
  );
  const jsonPanelText = useMemo(
    () =>
      valueOpen && jsonValue !== null ? fullValueText(jsonValue, VALUE_PANEL_MAX_CHARS) : null,
    [jsonValue, valueOpen],
  );
  const valueChars = panelText?.chars ?? (selection ? collapsedChars(selection) : null);
  const panelNotice = useMemo(() => {
    if (!selection || !panelText) return null;
    if (panelText.truncated) {
      return $t("jsonl.valueTruncated", {
        shown: panelText.text.length.toLocaleString(),
        total: panelText.chars.toLocaleString(),
      });
    }
    if (selection.source === "text" && entry?.textTruncated) {
      return $t("jsonl.valueTruncated", {
        shown: entry.text.length.toLocaleString(),
        total: entry.textChars.toLocaleString(),
      });
    }
    return null;
  }, [entry, panelText, selection]);

  return {
    selection,
    media,
    markdown,
    jsonValue,
    selectionKey,
    panelText,
    jsonPanelText,
    valueChars,
    panelNotice,
  };
}
