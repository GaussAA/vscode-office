/**
 * A string too large to structured-clone in one worker message. The worker replaces it with
 * a small placeholder and streams the characters in bounded chunks; the main thread keeps
 * the chunks as a rope and only joins them for an explicit Copy.
 */
export const LARGE_TEXT_THRESHOLD_CHARS = 4_000_000;
export const LARGE_TEXT_PREVIEW_CHARS = 20_000;
export const LARGE_TEXT_CHUNK_CHARS = 1_000_000;

export interface LargeText {
  readonly __parquetLargeText: true;
  readonly id: number;
  readonly length: number;
  readonly preview: string;
  readonly chunkCount: number;
  readonly chunks: string[];
}

export function isLargeText(value: unknown): value is LargeText {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<LargeText>;
  return (
    candidate.__parquetLargeText === true &&
    typeof candidate.id === "number" &&
    typeof candidate.length === "number" &&
    typeof candidate.preview === "string" &&
    typeof candidate.chunkCount === "number" &&
    Array.isArray(candidate.chunks)
  );
}

/** Join the rope. Call only for an explicit action such as Copy; never during rendering. */
export function largeTextToString(value: LargeText): string {
  return value.chunks.length > 0 ? value.chunks.join("") : value.preview;
}

export function createLargeTextPlaceholder(
  value: string,
  id: number,
  threshold = LARGE_TEXT_THRESHOLD_CHARS,
  chunkChars = LARGE_TEXT_CHUNK_CHARS,
): { placeholder: LargeText; chunks: string[] } | null {
  if (value.length <= threshold) return null;
  const chunks: string[] = [];
  for (let start = 0; start < value.length; start += chunkChars) {
    chunks.push(value.slice(start, start + chunkChars));
  }
  return {
    placeholder: {
      __parquetLargeText: true,
      id,
      length: value.length,
      preview: value.slice(0, LARGE_TEXT_PREVIEW_CHARS),
      chunkCount: chunks.length,
      chunks: [],
    },
    chunks,
  };
}

/**
 * Replace large strings in decoded rows with placeholders, returning the chunks to stream
 * separately. Nested plain arrays/objects are covered to depth 4; binary values and dates are
 * left untouched. Rows with nothing large keep their identity.
 */
export function splitLargeTextRows(
  rows: Record<string, unknown>[],
  nextId: () => number,
  options: { threshold?: number; chunkChars?: number } = {},
): { rows: Record<string, unknown>[]; pending: { id: number; chunks: string[] }[] } {
  const pending: { id: number; chunks: string[] }[] = [];
  const seen = new WeakSet<object>();
  const replace = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") {
      const split = createLargeTextPlaceholder(
        value,
        nextId(),
        options.threshold,
        options.chunkChars,
      );
      if (!split) return value;
      pending.push({ id: split.placeholder.id, chunks: split.chunks });
      return split.placeholder;
    }
    if (depth >= 4 || !value || typeof value !== "object") return value;
    if (value instanceof Uint8Array || value instanceof ArrayBuffer || value instanceof Date) {
      return value;
    }
    if (seen.has(value)) return value;
    seen.add(value);
    if (Array.isArray(value)) {
      let changed = false;
      const out = value.map((item) => {
        const next = replace(item, depth + 1);
        if (next !== item) changed = true;
        return next;
      });
      return changed ? out : value;
    }
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const next = replace(item, depth + 1);
      if (next !== item) changed = true;
      out[key] = next;
    }
    return changed ? out : value;
  };
  const replacedRows = rows.map((row) => replace(row, 0) as Record<string, unknown>);
  return { rows: pending.length > 0 ? replacedRows : rows, pending };
}
