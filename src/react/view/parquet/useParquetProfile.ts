import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ParquetColumnInfo, ParquetFileInfo } from "@/common/parquetReader";
import {
  emptyShareOf,
  type ParquetColumnScan,
  type ParquetColumnScanPayload,
  type ParquetEmptyShare,
  type ParquetEmptyShareScanPayload,
  type ParquetEmptyShareScanProgress,
  type ParquetProfile,
  type ParquetProfilePayload,
} from "@/common/parquetProfileTypes";
import { RequestGuard } from "../../util/requestGuard";
import { handler } from "../../util/vscode";
import { loadParquetShares, saveParquetShares, type ParquetShareScope } from "./parquetShareCache";

const EMPTY_STRUCTURED_SCAN = { loading: false, scanned: 0, total: 0, error: null };
const STRUCTURED_SCAN_BATCH = 32;

interface UseParquetProfileOptions {
  fileInfoRef: RefObject<ParquetFileInfo | null>;
  onBeforeOpenProfile: () => void;
}

/**
 * Owns host-provided column metadata: the profile, opt-in column scans and empty-share
 * answers (plus their persisted cache). File-open orchestration calls the reset/load/request
 * methods; the viewer renders the returned state and wires the two panel actions.
 */
export function useParquetProfile({ fileInfoRef, onBeforeOpenProfile }: UseParquetProfileOptions) {
  const [profile, setProfile] = useState<ParquetProfile | null>(null);
  const profileRequest = useRef(new RequestGuard());
  const [profilePanel, setProfilePanel] = useState<{ column: ParquetColumnInfo } | null>(null);
  const [columnScan, setColumnScan] = useState<ParquetColumnScan | null>(null);
  const [shares, setShares] = useState<Map<string, ParquetEmptyShare>>(() => new Map());
  const sharesRef = useRef<Map<string, ParquetEmptyShare>>(new Map());
  const shareScopeRef = useRef<ParquetShareScope | null>(null);
  const [structuredScan, setStructuredScan] = useState<{
    loading: boolean;
    scanned: number;
    total: number;
    error: string | null;
  }>(EMPTY_STRUCTURED_SCAN);
  const emptyShareRequest = useRef(new RequestGuard());
  const [scanLoading, setScanLoading] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const scanRequest = useRef(new RequestGuard());

  const commitShares = useCallback((incoming: Iterable<ParquetEmptyShare>) => {
    const next = new Map(sharesRef.current);
    for (const share of incoming) next.set(share.name, share);
    sharesRef.current = next;
    setShares(next);
    saveParquetShares(shareScopeRef.current, [...next.values()]);
  }, []);

  useEffect(() => {
    handler.on("parquetProfileData", (payload: ParquetProfilePayload | undefined) => {
      if (!payload || !profileRequest.current.isCurrent(payload.requestId)) return;
      profileRequest.current.settle(payload.requestId);
      setProfile(payload.profile);
    });
  }, []);

  useEffect(() => {
    handler.on("parquetColumnScanData", (payload: ParquetColumnScanPayload | undefined) => {
      if (!payload || !scanRequest.current.isCurrent(payload.requestId)) return;
      scanRequest.current.settle(payload.requestId);
      setScanLoading(false);
      const scan = payload.scan;
      if (scan) {
        setColumnScan(scan);
        commitShares([emptyShareOf(scan)]);
      } else {
        setScanError(payload.error ?? "The scan failed.");
      }
    });
  }, [commitShares]);

  useEffect(() => {
    handler.on(
      "parquetEmptyShareScanProgress",
      (payload: ParquetEmptyShareScanProgress | undefined) => {
        if (!payload || !emptyShareRequest.current.isCurrent(payload.requestId)) return;
        setStructuredScan((previous) => ({
          ...previous,
          loading: true,
          scanned: payload.scanned,
          total: payload.total,
        }));
      },
    );
    handler.on("parquetEmptyShareScanData", (payload: ParquetEmptyShareScanPayload | undefined) => {
      if (!payload || !emptyShareRequest.current.isCurrent(payload.requestId)) return;
      emptyShareRequest.current.settle(payload.requestId);
      const nextShares = payload.shares;
      if (!nextShares) {
        setStructuredScan({
          loading: false,
          scanned: 0,
          total: 0,
          error: payload.error ?? "The scan failed.",
        });
        return;
      }
      commitShares(nextShares);
      setStructuredScan(EMPTY_STRUCTURED_SCAN);
    });
  }, [commitShares]);

  const resetProfileForLoad = useCallback(() => {
    profileRequest.current.cancel();
    scanRequest.current.cancel();
    emptyShareRequest.current.cancel();
    sharesRef.current = new Map();
    shareScopeRef.current = null;
    setProfile(null);
    setShares(new Map());
    setStructuredScan(EMPTY_STRUCTURED_SCAN);
    setProfilePanel(null);
    setColumnScan(null);
    setScanError(null);
    setScanLoading(false);
  }, []);

  const loadShares = useCallback((scope: ParquetShareScope | null) => {
    shareScopeRef.current = scope;
    const cachedShares = new Map(loadParquetShares(scope).map((share) => [share.name, share]));
    sharesRef.current = cachedShares;
    setShares(cachedShares);
  }, []);

  const requestProfile = useCallback(() => {
    handler.emit("parquetProfile", { requestId: profileRequest.current.issue() });
  }, []);

  const resetCaches = useCallback(() => {
    sharesRef.current = new Map();
    setShares(new Map());
    setStructuredScan(EMPTY_STRUCTURED_SCAN);
    emptyShareRequest.current.cancel();
    scanRequest.current.cancel();
    setProfilePanel(null);
    setColumnScan(null);
    setScanError(null);
    setScanLoading(false);
  }, []);

  const dismissProfilePanel = useCallback(() => setProfilePanel(null), []);

  const closeProfilePanel = useCallback(() => {
    const name = profilePanel?.column.name;
    scanRequest.current.cancel();
    setProfilePanel(null);
    setColumnScan(null);
    setScanError(null);
    setScanLoading(false);
    if (!name) return;
    const row = Array.from(
      document.querySelectorAll<HTMLElement>(".parquet-viewer__list-item"),
    ).find((element) => element.dataset.column === name);
    row?.focus();
  }, [profilePanel]);

  const startScan = useCallback((column: ParquetColumnInfo) => {
    const requestId = scanRequest.current.issue();
    setScanLoading(true);
    setScanError(null);
    setColumnScan(null);
    handler.emit("parquetColumnScan", {
      requestId,
      name: column.name,
      cacheable: shareScopeRef.current !== null,
    });
  }, []);

  const openProfilePanel = useCallback(
    (column: ParquetColumnInfo) => {
      onBeforeOpenProfile();
      scanRequest.current.cancel();
      setProfilePanel({ column });
      setColumnScan(null);
      setScanError(null);
      const stats = profile?.columns.find((candidate) => candidate.name === column.name);
      if (stats === undefined || stats.state === "missing") {
        setScanLoading(false);
        return;
      }
      startScan(column);
    },
    [onBeforeOpenProfile, profile, startScan],
  );

  useEffect(() => {
    if (!profilePanel) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeProfilePanel();
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [profilePanel, closeProfilePanel]);

  const scanStructured = useCallback(() => {
    const info = fileInfoRef.current;
    if (!info) return;
    const names = info.columns
      .filter((column) => column.nested && !sharesRef.current.has(column.name))
      .slice(0, STRUCTURED_SCAN_BATCH)
      .map((column) => column.name);
    if (names.length === 0) return;
    emptyShareRequest.current.cancel();
    const requestId = emptyShareRequest.current.issue();
    setStructuredScan({ loading: true, scanned: 0, total: 0, error: null });
    handler.emit("parquetEmptyShareScan", {
      requestId,
      names,
      cacheable: shareScopeRef.current !== null,
    });
  }, [fileInfoRef]);

  return {
    profile,
    profilePanel,
    columnScan,
    shares,
    structuredScan,
    scanLoading,
    scanError,
    resetProfileForLoad,
    loadShares,
    requestProfile,
    resetCaches,
    dismissProfilePanel,
    closeProfilePanel,
    openProfilePanel,
    startScan,
    scanStructured,
  };
}
