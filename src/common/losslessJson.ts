/**
 * JSON parsing that does not round numbers.
 *
 * `JSON.parse` turns every number into a double, so `9007199254740993` becomes
 * `9007199254740992` and `1e400` becomes `Infinity` (then `null` after serialization). A
 * read-only inspector must not silently rewrite a value it is showing. Numbers are therefore
 * kept as their source lexeme in a plain object, which survives the host → webview structured
 * clone, and the known consumers format that wrapper back to the exact token.
 *
 * The parser is intentionally strict JSON (the same grammar as `JSON.parse`). On malformed
 * input it delegates to native `JSON.parse` so callers keep the platform's SyntaxError
 * message and position. Every other value is a normal JS value: object, array, string,
 * boolean or null. Object keys are defined as own data properties so a JSON `"__proto__"` key
 * stays data instead of mutating the result's prototype.
 */

export const RAW_JSON_NUMBER_KEY = "__officeViewerRawNumber";

/** A number in a parsed JSON tree, kept as the exact token written in the source. */
export interface RawJsonNumber {
  readonly [RAW_JSON_NUMBER_KEY]: string;
}

const NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

export function isRawJsonNumber(value: unknown): value is RawJsonNumber {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1 || keys[0] !== RAW_JSON_NUMBER_KEY) return false;
  const raw = (value as Record<string, unknown>)[RAW_JSON_NUMBER_KEY];
  return typeof raw === "string" && NUMBER_PATTERN.test(raw);
}

export function rawJsonNumberText(value: RawJsonNumber): string {
  return value[RAW_JSON_NUMBER_KEY];
}

const parquetJsonDecoder = new TextDecoder();

/**
 * `parsers.jsonFromBytes` override for hyparquet's JSON-annotated columns. The default parser
 * uses `JSON.parse` and loses integers exactly like our JSONL/JSON path used to.
 */
export function jsonFromParquetBytes(bytes: Uint8Array | null | undefined): unknown {
  if (bytes == null) return bytes;
  return parseJsonLossless(parquetJsonDecoder.decode(bytes));
}

function rawJsonNumber(raw: string): RawJsonNumber {
  return { [RAW_JSON_NUMBER_KEY]: raw };
}

/**
 * Parse strict JSON without coercing any number to a JS double.
 *
 * The parser is recursive descent. On an error it calls native JSON.parse with the original
 * text, so the thrown SyntaxError is the platform's rather than a home-grown message.
 */
export function parseJsonLossless(text: string): unknown {
  const length = text.length;
  let at = 0;

  const fail = (): never => {
    // Native JSON.parse always throws for the malformed inputs that reach here. This call is
    // the single source of error messages and positions; it never returns.
    JSON.parse(text);
    throw new SyntaxError("Invalid JSON");
  };

  const skipWhitespace = (): void => {
    while (at < length) {
      const code = text.charCodeAt(at);
      if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) at++;
      else break;
    }
  };

  const isDigit = (code: number): boolean => code >= 0x30 && code <= 0x39;
  const isHex = (code: number): boolean =>
    isDigit(code) || (code >= 0x41 && code <= 0x46) || (code >= 0x61 && code <= 0x66);

  const parseStringToken = (): string => {
    // `at` points at the opening quote. Decode in place: calling JSON.parse per string token
    // would make a record with n strings do n extra native parses and break the single-parse
    // invariant the JSONL/JSON services are tested for.
    const start = at;
    at++;
    let pieces: string[] | null = null;
    let chunk = start + 1;
    while (at < length) {
      const code = text.charCodeAt(at);
      if (code === 0x22) {
        const tail = text.slice(chunk, at);
        at++;
        if (pieces === null) return tail;
        pieces.push(tail);
        return pieces.join("");
      }
      if (code === 0x5c) {
        if (pieces === null) pieces = [];
        pieces.push(text.slice(chunk, at));
        at++;
        if (at >= length) fail();
        const escaped = text.charCodeAt(at);
        if (escaped === 0x75) {
          for (let offset = 1; offset <= 4; offset++) {
            if (at + offset >= length || !isHex(text.charCodeAt(at + offset))) fail();
          }
          pieces.push(String.fromCharCode(Number.parseInt(text.slice(at + 1, at + 5), 16)));
          at += 5;
          chunk = at;
          continue;
        }
        switch (escaped) {
          case 0x22:
            pieces.push('"');
            break;
          case 0x5c:
            pieces.push("\\");
            break;
          case 0x2f:
            pieces.push("/");
            break;
          case 0x62:
            pieces.push("\b");
            break;
          case 0x66:
            pieces.push("\f");
            break;
          case 0x6e:
            pieces.push("\n");
            break;
          case 0x72:
            pieces.push("\r");
            break;
          case 0x74:
            pieces.push("\t");
            break;
          default:
            fail();
        }
        at++;
        chunk = at;
        continue;
      }
      if (code < 0x20) fail();
      at++;
    }
    return fail();
  };

  const parseNumberToken = (): RawJsonNumber => {
    const start = at;
    if (text.charCodeAt(at) === 0x2d) at++;
    if (at >= length) fail();
    if (text.charCodeAt(at) === 0x30) {
      at++;
    } else if (text.charCodeAt(at) >= 0x31 && text.charCodeAt(at) <= 0x39) {
      at++;
      while (at < length && isDigit(text.charCodeAt(at))) at++;
    } else {
      fail();
    }
    if (at < length && text.charCodeAt(at) === 0x2e) {
      at++;
      if (at >= length || !isDigit(text.charCodeAt(at))) fail();
      while (at < length && isDigit(text.charCodeAt(at))) at++;
    }
    if (at < length) {
      const code = text.charCodeAt(at);
      if (code === 0x65 || code === 0x45) {
        at++;
        if (at < length && (text.charCodeAt(at) === 0x2b || text.charCodeAt(at) === 0x2d)) at++;
        if (at >= length || !isDigit(text.charCodeAt(at))) fail();
        while (at < length && isDigit(text.charCodeAt(at))) at++;
      }
    }
    return rawJsonNumber(text.slice(start, at));
  };

  const defineData = (target: Record<string, unknown>, key: string, value: unknown): void => {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  };

  const parseValue = (): unknown => {
    skipWhitespace();
    if (at >= length) fail();
    const code = text.charCodeAt(at);
    if (code === 0x7b) {
      at++;
      const result: Record<string, unknown> = {};
      skipWhitespace();
      if (text.charCodeAt(at) === 0x7d) {
        at++;
        return result;
      }
      for (;;) {
        skipWhitespace();
        if (text.charCodeAt(at) !== 0x22) fail();
        const key = parseStringToken();
        skipWhitespace();
        if (text.charCodeAt(at) !== 0x3a) fail();
        at++;
        defineData(result, key, parseValue());
        skipWhitespace();
        const next = text.charCodeAt(at);
        if (next === 0x2c) {
          at++;
          continue;
        }
        if (next === 0x7d) {
          at++;
          return result;
        }
        fail();
      }
    }
    if (code === 0x5b) {
      at++;
      const result: unknown[] = [];
      skipWhitespace();
      if (text.charCodeAt(at) === 0x5d) {
        at++;
        return result;
      }
      for (;;) {
        result.push(parseValue());
        skipWhitespace();
        const next = text.charCodeAt(at);
        if (next === 0x2c) {
          at++;
          continue;
        }
        if (next === 0x5d) {
          at++;
          return result;
        }
        fail();
      }
    }
    if (code === 0x22) return parseStringToken();
    if (code === 0x74) {
      if (text.startsWith("true", at)) {
        at += 4;
        return true;
      }
      fail();
    }
    if (code === 0x66) {
      if (text.startsWith("false", at)) {
        at += 5;
        return false;
      }
      fail();
    }
    if (code === 0x6e) {
      if (text.startsWith("null", at)) {
        at += 4;
        return null;
      }
      fail();
    }
    if (code === 0x2d || isDigit(code)) return parseNumberToken();
    return fail();
  };

  const value = parseValue();
  skipWhitespace();
  if (at !== length) fail();
  return value;
}
