import "./Entry.less";
import { CopyOutlined } from "@ant-design/icons";
import { $t } from "../../i18n/i18nConfig.ts";
import { Button, ConfigProvider, Modal, Segmented, Tree } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { DataNode } from "antd/es/tree";
import type { JsonlEntryDetail } from "../../../common/jsonlTypes.ts";
import { JSONL_MAX_LINE_BYTES } from "../../../common/jsonlTypes.ts";
import { embeddedMediaBytes, parseEmbeddedMedia } from "../../../common/embeddedImage.ts";
import { looksLikeMarkdown } from "@/common/markdownDetect";
import { MAX_MEDIA_SAVE_BYTES, type MediaSaveResult } from "../../../common/mediaSaveTypes.ts";
import { SUMMARY_CHARS, VALUE_PANEL_MAX_CHARS } from "../../../common/recordConstants.ts";
import {
  AUTO_EXPAND_LIMIT,
  EXPAND_ALL_CONFIRM,
  ROW_HEIGHT,
  buildEntryModel,
  formatBytes,
  fullValueText,
  isComposite,
  jsonText,
  makePathKey,
  preview,
  readPathKey,
  summaryHead,
  typeLabel,
  type NodeModel,
} from "./entryFormat.ts";
import EntryValuePanel from "./EntryValuePanel.tsx";
import { chipClass, chipLabel, toAntdNodes } from "./entryTreeAdapter.tsx";
import { detailKeyAction } from "./entryKeys.ts";
import {
  collapsedChars,
  rawSummary,
  readActiveValue,
  readCopyPath,
  readPanel,
  readSelection,
} from "./entrySelection.ts";
import { MOTION_BASE_MS, MOTION_FAST_MS, motionEnabled } from "../../util/motion.ts";
import { sendMediaSave } from "../../util/mediaSave.ts";
import { handler } from "../../util/vscode.ts";
import { JSON_CONTAINER_PARSE_MAX_CHARS } from "../../util/jsonTokens.ts";

export type DetailMode = "tree" | "raw";

interface Props {
  index: number;
  entry: JsonlEntryDetail | null;
  loading: boolean;
  mode: DetailMode;
  onModeChange: (mode: DetailMode) => void;
  /** The bottom bar owns the row; the detail's identity and actions portal into it. */
  actionsHost: HTMLElement | null;
  /** Row prefix; JSONL defaults to `L<n>`, JSON preview passes `[n]` or `root`. */
  entryLabel?: string;
  /** Search term to mark in keys and values; long-string summaries are centred on it. */
  highlight?: string;
  /** Key to expand, select and reveal after a search result is chosen. */
  revealKey?: string | null;
  /** Bumped when the same key is chosen again; a value-only reveal would bail out. */
  revealNonce?: number;
}

/** Right pane: the full tree (or raw text) of exactly one entry. */
export default function EntryDetail({
  index,
  entry,
  loading,
  mode,
  onModeChange,
  actionsHost,
  entryLabel,
  highlight,
  revealKey,
  revealNonce,
}: Props) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  const copyTimer = useRef(0);
  const [height, setHeight] = useState(320);
  /**
   * null means "follow the default expansion for this entry"; the first toggle pins an
   * explicit set. The pane is keyed by entry index, so switching entries remounts it and
   * both this and `activeKey` fall back to their defaults.
   */
  const [expanded, setExpanded] = useState<React.Key[] | null>(null);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [copied, setCopied] = useState<"value" | "path" | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const saveTimer = useRef(0);
  /** The selection panel under the tree; collapsed by default so the tree keeps its height. */
  const [valueOpen, setValueOpen] = useState(false);
  const [lastSelectionKey, setLastSelectionKey] = useState("");

  // The model decides its own depth budget, so render no longer has to count first and then
  // build. A search reveal needs the whole path, so it is eager.
  const model = useMemo(
    () =>
      entry?.kind === "value"
        ? buildEntryModel(entry.value, {
            lazyDepth: revealKey ? Number.POSITIVE_INFINITY : entry.size > 200_000 ? 2 : 3,
            ...(highlight ? { highlight } : {}),
          })
        : null,
    [entry, revealKey, highlight],
  );

  const defaultExpanded = useMemo<React.Key[]>(() => {
    if (!model) return [];
    return model.count <= AUTO_EXPAND_LIMIT ? model.keys : model.shallowKeys;
  }, [model]);
  const expandedKeys = expanded ?? defaultExpanded;

  // A search result points at a key; expand its ancestors and select it. The record is keyed
  // by index in the JSON preview, so this runs once per selected record/reveal.
  useEffect(() => {
    if (!revealKey || !model) return;
    const segments = readPathKey(revealKey);
    const ancestors = segments
      .slice(1)
      .map((_, position) => makePathKey(segments.slice(0, position + 1)));
    // eslint-disable-next-line react/set-state-in-effect -- a reveal must expand its ancestors
    setExpanded((previous) =>
      Array.from(new Set([...(previous ?? defaultExpanded), ...ancestors, revealKey])),
    );
    setActiveKey(revealKey);
  }, [defaultExpanded, model, revealKey, revealNonce]);

  // The host ships the value, not the raw line (ADR-0030): Raw is a summary too, and the
  // value panel is where the full content is read.

  useEffect(() => {
    // Measure the tree's own box, not the pane: the value bar takes height from the pane and
    // a virtual list sized to the pane would draw rows underneath it.
    const element = bodyRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setHeight(Math.max(120, element.clientHeight)));
    observer.observe(element);
    setHeight(Math.max(120, element.clientHeight));
    return () => observer.disconnect();
  }, []);

  useEffect(
    () => () => {
      window.clearTimeout(copyTimer.current);
      window.clearTimeout(saveTimer.current);
    },
    [],
  );

  const showSaveNotice = useCallback((text: string) => {
    setSaveNotice(text);
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => setSaveNotice(null), 4000);
  }, []);

  const flash = useCallback((kind: "value" | "path") => {
    setCopied(kind);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(null), 1200);
  }, []);

  const copy = useCallback(
    async (text: string, kind: "value" | "path") => {
      try {
        await navigator.clipboard.writeText(text);
        flash(kind);
      } catch {
        // clipboard unavailable; ignore
      }
    },
    [flash],
  );

  const activeValue = useCallback(() => readActiveValue(entry, activeKey), [entry, activeKey]);

  /**
   * The selection panel is the only full-text channel (ADR-0030). `readSelection` owns the
   * rules (root fallback, error lines, active key, labels); the full text is built only when
   * the panel opens, because stringifying a whole subtree for a bar the user may never expand
   * is the expensive half.
   */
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
    if (value && typeof value === "object") return value;
    if (typeof value !== "string" || value.length > JSON_CONTAINER_PARSE_MAX_CHARS) {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  }, [media, markdown, selection]);
  const selectionKey = selection ? `${index}:${selection.source}:${selection.panelPath}` : "";
  const saveMedia = useCallback(async () => {
    if (!selection || typeof selection.value !== "string" || !media) return;
    const image = media.kind === "image";
    if (media.bytes > MAX_MEDIA_SAVE_BYTES) {
      showSaveNotice(
        $t(image ? "jsonl.imageTooLarge" : "parquet.mediaTooLarge", {
          max: String(MAX_MEDIA_SAVE_BYTES / 1024 / 1024),
        }),
      );
      return;
    }
    const bytes = embeddedMediaBytes(selection.value);
    if (!bytes) {
      showSaveNotice(
        $t(image ? "jsonl.imageSaveFailed" : "parquet.mediaSaveFailed", {
          error: image ? "Invalid image data" : "Invalid media data",
        }),
      );
      return;
    }
    try {
      const result = await sendMediaSave(
        handler,
        bytes,
        `${image ? "image" : "media"}-${index + 1}.${media.extension}`,
      );
      if (result === "too-large") {
        showSaveNotice(
          $t(image ? "jsonl.imageTooLarge" : "parquet.mediaTooLarge", {
            max: String(MAX_MEDIA_SAVE_BYTES / 1024 / 1024),
          }),
        );
      }
    } catch (cause) {
      showSaveNotice(
        $t(image ? "jsonl.imageSaveFailed" : "parquet.mediaSaveFailed", {
          error: cause instanceof Error ? cause.message : String(cause),
        }),
      );
    }
  }, [selection, media, index, showSaveNotice]);

  useEffect(() => {
    handler.on("mediaSaveResult", (payload: MediaSaveResult | undefined) => {
      if (!payload || payload.cancelled) return;
      const image = media?.kind === "image";
      if (payload.saved) {
        showSaveNotice(
          $t(image ? "jsonl.imageSaved" : "parquet.mediaSaved", { path: payload.path ?? "" }),
        );
      } else {
        showSaveNotice(
          $t(image ? "jsonl.imageSaveFailed" : "parquet.mediaSaveFailed", {
            error: payload.error ?? "Unknown error",
          }),
        );
      }
    });
  }, [media?.kind, showSaveNotice]);

  // Selecting an inline media leaf opens the value panel immediately, like parquet media.
  // Adjust state during render (not in an effect) so the panel is already open on the first
  // committed paint; a user who closes it on the same leaf is not forced open again.
  if (selectionKey !== lastSelectionKey) {
    setLastSelectionKey(selectionKey);
    setSaveNotice(null);
    if (media) setValueOpen(true);
  }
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

  /** Says what was cut, whichever budget cut it: the panel's or the host's text cap. */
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

  /** One adapter build per entry/expansion change; it used to run on every render. */
  const [loadedChildren, setLoadedChildren] = useState<Map<string, NodeModel[]>>(() => new Map());
  const treeData = useMemo<DataNode[]>(() => {
    if (!model) return [];
    const nodes = toAntdNodes(model.nodes, highlight, loadedChildren);
    if (model.truncated) {
      nodes.push({
        key: "__truncated__",
        isLeaf: true,
        selectable: false,
        title: (
          <span className="jsonl-more">
            {$t("jsonl.treeTruncated", { count: model.limit.toLocaleString() })}
          </span>
        ),
      });
    }
    return nodes;
  }, [model, highlight, loadedChildren]);

  const loadData = useCallback(
    async (node: DataNode) => {
      const source = (node as DataNode & { dataRef?: NodeModel }).dataRef;
      if (!source?.lazy) return;
      // Yield once so the expand spinner paints before building this node's children.
      await Promise.resolve();
      const built = buildEntryModel(source.value, {
        lazyDepth: 1,
        pathPrefix: source.path,
        ...(highlight ? { highlight } : {}),
      });
      // rc-tree passes a copy of the DataNode to `loadData`, and its entities are converted
      // from the old treeData; a new map makes the adapter rebuild a node that has children.
      setLoadedChildren((previous) => {
        const next = new Map(previous);
        next.set(String(node.key), built.nodes);
        return next;
      });
    },
    [highlight],
  );

  const onExpand = useCallback((keys: React.Key[]) => setExpanded(keys), []);
  const onSelect = useCallback(
    (keys: React.Key[]) => setActiveKey(keys.length ? String(keys[0]) : null),
    [],
  );

  // Opening the value panel flips `valueOpen` in this component. Without this memo, that
  // re-rendered every memoized tree node for a 1.3 MB object just to show a panel; with it,
  // only the panel subtree updates.
  const tree = useMemo(
    () => (
      <ConfigProvider
        theme={{
          // Expand/collapse is instant on purpose: a 20k-node tree re-flows on every expand and
          // the frame gate (`jsonl-frames-expand`) treats motion there as a regression.
          token: {
            motion: motionEnabled(),
            motionDurationMid: motionEnabled() ? `${MOTION_BASE_MS / 1000}s` : "0s",
            motionDurationFast: motionEnabled() ? `${MOTION_FAST_MS / 1000}s` : "0s",
          },
        }}
      >
        <Tree
          className="jsonl-detail__tree"
          treeData={treeData}
          expandedKeys={expandedKeys}
          onExpand={onExpand}
          selectedKeys={activeKey ? [activeKey] : []}
          onSelect={onSelect}
          loadData={loadData}
          height={height}
          itemHeight={ROW_HEIGHT}
          virtual
          showIcon={false}
        />
      </ConfigProvider>
    ),
    [treeData, expandedKeys, height, activeKey, onExpand, onSelect, loadData],
  );

  const copyValue = useCallback(() => {
    if (!entry) return;
    void copy(jsonText(activeValue()), "value");
  }, [entry, activeValue, copy]);

  const copyPath = useCallback(() => {
    void copy(readCopyPath(entry, activeKey, index, entryLabel), "path");
  }, [entry, activeKey, index, entryLabel, copy]);

  const expandAll = useCallback(() => {
    if (!model) return;
    if (model.count > EXPAND_ALL_CONFIRM) {
      Modal.confirm({
        title: $t("jsonl.expandAllConfirmTitle"),
        content: $t("jsonl.expandAllConfirmBody", {
          count: `${model.count}${model.truncated ? "+" : ""}`,
        }),
        okText: $t("jsonl.expandAll"),
        cancelText: $t("common.cancel"),
        onOk: () => setExpanded(model.keys),
      });
      return;
    }
    setExpanded(model.keys);
  }, [model]);

  const collapseAll = useCallback(() => setExpanded([]), []);

  const mutateExpansion = useCallback(
    (update: (keys: React.Key[]) => React.Key[]) => {
      setExpanded(update(expandedKeys));
    },
    [expandedKeys],
  );

  const toggleValue = useCallback(() => {
    if (!selection) return;
    setValueOpen((open) => !open);
  }, [selection]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      // The value toggle, the segmented control and the panel's own scroll area are real
      // controls; the keymap lets them handle Enter/Space/arrows themselves or the panel
      // would open and immediately close. Copy stays ahead of that guard.
      const target = event.target;
      const onControl =
        target instanceof Element &&
        !!target.closest("button, input, textarea, [role=radio], .jsonl-valuebar__body");
      const nativeText =
        target instanceof Element && !!target.closest("input, textarea, .jsonl-valuebar__body");
      const action = detailKeyAction({
        key: event.key,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        defaultPrevented: event.defaultPrevented,
        onControl,
        nativeText,
        hasSelection: !!selection,
        panelOpen: valueOpen,
        hasActiveKey: !!activeKey,
      });
      switch (action.type) {
        case "close-panel":
          event.preventDefault();
          setValueOpen(false);
          // The panel's scroll area is unmounted here; leaving focus on <body> would strand
          // a keyboard user at the top of the document.
          toggleRef.current?.focus();
          return;
        case "copy":
          event.preventDefault();
          if (action.target === "path") copyPath();
          else copyValue();
          return;
        case "toggle-panel":
          event.preventDefault();
          toggleValue();
          return;
        case "expand":
        case "collapse":
        case "toggle-expand": {
          if (!activeKey) return;
          event.preventDefault();
          mutateExpansion((keys) => {
            const open = keys.includes(activeKey);
            if (action.type === "expand") return open ? keys : [...keys, activeKey];
            if (action.type === "collapse") return keys.filter((key) => key !== activeKey);
            return open ? keys.filter((key) => key !== activeKey) : [...keys, activeKey];
          });
          return;
        }
        case "ignore":
          return;
      }
    },
    [activeKey, copyPath, copyValue, mutateExpansion, selection, toggleValue, valueOpen],
  );

  const header = (
    <div className="jsonl-detail__header">
      {(entry || loading) && (
        <span className="jsonl-detail__index">{entryLabel ?? `L${index + 1}`}</span>
      )}
      {entry && (
        <span className={`jsonl-chip jsonl-chip--${chipClass(entry)}`}>{chipLabel(entry)}</span>
      )}
      {entry && <span className="jsonl-meta">{formatBytes(entry.size)}</span>}
      <span className="jsonl-detail__spacer" />
      {entry?.kind === "value" && model && (
        <>
          <Button size="small" type="text" onClick={expandAll}>
            {$t("jsonl.expandAll")}
          </Button>
          <Button size="small" type="text" onClick={collapseAll}>
            {$t("jsonl.collapseAll")}
          </Button>
        </>
      )}
      {entry && entry.kind !== "empty" && (
        <>
          <Button size="small" type="text" icon={<CopyOutlined />} onClick={copyValue}>
            {copied === "value" ? $t("common.copied") : $t("jsonl.value")}
          </Button>
          <Button size="small" type="text" onClick={copyPath}>
            {copied === "path" ? $t("common.copied") : $t("jsonl.path")}
          </Button>
        </>
      )}
      <Segmented
        size="small"
        value={mode}
        disabled={!entry}
        onChange={(value) => onModeChange(value as DetailMode)}
        options={[
          { label: $t("jsonl.tree"), value: "tree" },
          { label: $t("jsonl.raw"), value: "raw" },
        ]}
      />
    </div>
  );

  const rawView = useMemo(() => {
    if (!entry) return null;
    // A value line ships its 120-character `raw` summary, not the line; an error line ships
    // its text because that text is the content. Either way the view is a summary.
    const source = entry.kind === "value" ? entry.raw : entry.text;
    const summary = summaryHead(source);
    return (
      <div className="jsonl-detail__rawpane">
        {entry.textChars > summary.text.length && (
          <div className="jsonl-detail__notice">
            {$t("jsonl.valueTruncated", {
              shown: summary.text.length.toLocaleString(),
              total: entry.textChars.toLocaleString(),
            })}
          </div>
        )}
        <pre className="jsonl-detail__raw">{summary.text}</pre>
      </div>
    );
  }, [entry]);

  let body: React.ReactNode;
  if (!entry) {
    body = (
      <div className="jsonl-empty">{loading ? $t("jsonl.loading") : $t("jsonl.selectEntry")}</div>
    );
  } else if (entry.kind === "empty") {
    body = <div className="jsonl-empty">{$t("jsonl.emptyLine")}</div>;
  } else if (mode === "raw") {
    body = rawView;
  } else if (entry.kind === "invalid") {
    body = (
      <div className="jsonl-detail__error">
        <div className="jsonl-chip jsonl-chip--error">{$t("jsonl.invalidJson")}</div>
        <div className="jsonl-detail__notice">
          {$t("jsonl.summaryOnly", { chars: SUMMARY_CHARS })}
        </div>
        <pre className="jsonl-detail__raw">{rawSummary(entry).text}</pre>
      </div>
    );
  } else if (entry.kind === "too-large") {
    body = (
      <div className="jsonl-detail__error">
        <div className="jsonl-chip jsonl-chip--warn">{$t("jsonl.tooLargeToParse")}</div>
        <div className="jsonl-detail__notice">
          {$t("jsonl.tooLargeHint", { limit: formatBytes(JSONL_MAX_LINE_BYTES) })}
        </div>
        <div className="jsonl-detail__notice">
          {$t("jsonl.summaryOnly", { chars: SUMMARY_CHARS })}
        </div>
        <pre className="jsonl-detail__raw">{rawSummary(entry).text}</pre>
      </div>
    );
  } else if (!isComposite(entry.value)) {
    body = (
      <div className="jsonl-detail__scalar">
        <span className="jsonl-type">{typeLabel(entry.value)}</span>
        <span className="jsonl-val">
          {entry.value === undefined ? "—" : preview(entry.value, highlight)}
        </span>
      </div>
    );
  } else if (model) {
    body = tree;
  } else {
    body = <div className="jsonl-empty">{$t("jsonl.noTree")}</div>;
  }

  const valuePanel = selection ? (
    <EntryValuePanel
      path={selection.panelPath}
      preview={selection.preview}
      typeLabel={selection.typeLabel}
      chars={media ? null : valueChars}
      open={valueOpen}
      panel={panelText}
      notice={panelNotice}
      toggleRef={toggleRef}
      onToggle={toggleValue}
      media={media}
      markdown={markdown}
      jsonText={jsonPanelText}
      mediaUrl={media && typeof selection.value === "string" ? selection.value : null}
      onSaveMedia={media ? saveMedia : null}
      saveNotice={media ? saveNotice : null}
      viewKey={selectionKey}
    />
  ) : null;

  return (
    <div className="jsonl-detail" tabIndex={-1} onKeyDown={onKeyDown}>
      {actionsHost ? createPortal(header, actionsHost) : null}
      <div className="jsonl-detail__body" ref={bodyRef}>
        {body}
      </div>
      {valuePanel}
    </div>
  );
}
