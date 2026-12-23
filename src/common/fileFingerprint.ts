/**
 * A file identity that is cheap to compare across the host and the webview.
 *
 * `key` is the stable document identity (scheme + URI); `size`, `mtimeMs` and `ctimeMs` are a
 * cheap snapshot, not a content hash. The ctime catches a same-size rewrite whose mtime was
 * restored (rsync -t, touch -r, archive extraction); an old cache entry without it is a miss.
 * Virtual documents have no stat at all, which callers represent as a null fingerprint.
 */
export interface FileFingerprint {
  key: string;
  size: number;
  mtimeMs: number;
  ctimeMs?: number;
}

/** Same document and same stat snapshot? Used by cache lookups before decoding a stored payload. */
export function sameFileFingerprint(
  left: Pick<FileFingerprint, "size" | "mtimeMs" | "ctimeMs"> | null | undefined,
  right: Pick<FileFingerprint, "size" | "mtimeMs" | "ctimeMs"> | null | undefined,
): boolean {
  if (!left || !right) return false;
  return (
    left.size === right.size && left.mtimeMs === right.mtimeMs && left.ctimeMs === right.ctimeMs
  );
}
