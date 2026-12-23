/**
 * Shared JSON syntax tokenizer. The parquet inspector and the JSONL/JSON value panel both
 * render the same canonical JSON text, so the token boundaries and budgets live in one place.
 */

export type JsonTokenType =
  | "key"
  | "string"
  | "number"
  | "boolean"
  | "null"
  | "punct"
  | "ellipsis"
  /** Whitespace between tokens; only emitted when `preserveWhitespace` is on (the inspector). */
  | "space";

export interface JsonToken {
  type: JsonTokenType;
  text: string;
}

export interface JsonTokenizeOptions {
  /**
   * Emit the text between tokens as `space` tokens. The grid's one-line preview does not need
   * it; the expanded inspector renders indented JSON and must preserve newlines/indentation.
   */
  preserveWhitespace?: boolean;
  maxTokens?: number;
  maxChars?: number;
}

/** Enough tokens to explain a nested row at a glance; the title still has the full value. */
const MAX_PREVIEW_TOKENS = 80;
const MAX_PREVIEW_CHARS = 320;
/** The value-panel preview budget; Raw remains the full-text channel. */
export const JSON_PREVIEW_LIMIT = 20_000;
/** Parsing a JSON container larger than this would freeze the grid on huge text cells. */
export const JSON_CONTAINER_PARSE_MAX_CHARS = 2_000_000;
/** A defensive cap for callers that still hand the tokenizer an unbounded string. */
const MAX_TOKENIZE_SCAN = 1_000_000;

/**
 * Split canonical JSON into colourisable tokens. The caller decides the class names; this
 * only labels syntax. Keys are strings followed by `:`, which is the one piece of context a
 * flat token list needs to distinguish `"name"` from `"alpha"`.
 */
export function tokenizeJson(text: string, options: JsonTokenizeOptions = {}): JsonToken[] {
  // Bare non-finite tokens come from Parquet containers: JSON has no spelling for them, but
  // turning them into `null` would erase the distinction the value panel is meant to show.
  const tokenPattern =
    /("(?:\\.|[^"\\])*")|([{}[\],:])|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|-Infinity|Infinity|NaN)|(true|false|null)/g;
  const tokens: JsonToken[] = [];
  let usedChars = 0;
  let lastEnd = 0;
  let match: RegExpExecArray | null;
  const maxTokens = options.maxTokens ?? MAX_PREVIEW_TOKENS;
  const maxChars = options.maxChars ?? MAX_PREVIEW_CHARS;
  // The regex must never walk a whole multi-megabyte string token: V8's backtracking stack
  // overflows on a giant escaped JSON string before the token/char budget can apply.
  const scanLimit = Number.isFinite(maxChars)
    ? Math.min(text.length, MAX_TOKENIZE_SCAN, Math.max(maxChars + 2048, 4096))
    : Math.min(text.length, MAX_TOKENIZE_SCAN);
  const scanText = text.slice(0, scanLimit);

  const appendEllipsis = () => {
    if (tokens.at(-1)?.type === "ellipsis") return;
    tokens.push({ type: "ellipsis", text: "…" });
  };
  /** Preserve the gap before the next token when the caller renders indented JSON. */
  const pushGap = (end: number) => {
    if (!options.preserveWhitespace || end <= lastEnd) return;
    tokens.push({ type: "space", text: scanText.slice(lastEnd, end) });
    lastEnd = end;
  };

  while ((match = tokenPattern.exec(scanText))) {
    pushGap(match.index);
    const raw = match[0];
    const end = match.index + raw.length;
    lastEnd = end;
    if (tokens.length >= maxTokens) {
      appendEllipsis();
      return tokens;
    }

    let type: JsonTokenType = "punct";
    if (match[1]) {
      const after = scanText.slice(end);
      type = /^\s*:/.test(after) ? "key" : "string";
    } else if (match[3]) {
      type = "number";
    } else if (match[4]) {
      type = match[4] === "null" ? "null" : "boolean";
    }

    const remaining = maxChars - usedChars;
    if (raw.length > remaining) {
      tokens.push({ type, text: `${raw.slice(0, Math.max(1, remaining - 1))}…` });
      return tokens;
    }
    tokens.push({ type, text: raw });
    usedChars += raw.length;
  }

  pushGap(scanText.length);
  if (scanLimit < text.length || (text.endsWith("…") && tokens.at(-1)?.type !== "ellipsis")) {
    appendEllipsis();
  }
  return tokens;
}
