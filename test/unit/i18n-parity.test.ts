import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import en from "@/react/i18n/messages/en";
import zhCn from "@/react/i18n/messages/zh-cn";
import zhTw from "@/react/i18n/messages/zh-tw";
import ja from "@/react/i18n/messages/ja";
import de from "@/react/i18n/messages/de";
import fr from "@/react/i18n/messages/fr";
import es from "@/react/i18n/messages/es";
import ptBr from "@/react/i18n/messages/pt-br";
import ko from "@/react/i18n/messages/ko";
import ru from "@/react/i18n/messages/ru";

/**
 * The message catalog is the one place a user-visible string is allowed to live, and there
 * are ten of them. Nothing checked that they agreed, so nine `parquet.*` keys existed in
 * English only and every non-English user silently fell back — for the fork's headline
 * feature. These tests make that a red build.
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

const LOCALES = {
  en,
  "zh-cn": zhCn,
  "zh-tw": zhTw,
  ja,
  de,
  fr,
  es,
  "pt-br": ptBr,
  ko,
  ru,
};

/**
 * Known translation debt, per locale. The number may only go down: adding an English string
 * without translating it raises this budget, which is exactly the kind of change that should
 * be a conscious decision rather than a silent fallback.
 *
 * The budget covers the `parquet` chrome and the whole `jsonl` viewer, plus the three
 * summary / value-panel strings ADR-0030 added to English. Translating them into seven
 * languages is a job for a native speaker, not a commit hook; until then the English fallback
 * is correct but unlocalised, and this budget keeps the gap from growing.
 * A partial `jsonl` block is deliberately not shipped: a handful of translated strings inside
 * an otherwise English viewer made one header mixed-language, which is worse than fallback.
 * The count is exact, not slack: a new English key must either be translated or move this
 * number up in the same commit. ADR-0037 added four JSONL image-view strings; they are
 * translated in zh-cn/zh-tw, while the seven locales that already fall back the whole JSONL
 * viewer (no partial jsonl block is shipped) carry four more missing keys until a native
 * translation of that viewer is done. P1's inline-image Save As adds four more JSONL strings,
 * translated in zh-cn/zh-tw and raising the same seven budgets by four.
 * German, French, Spanish, Brazilian Portuguese, Japanese, Korean and Russian have complete
 * JSONL/JSON and parquet chrome translations, so their budgets are zero.
 */
const MAX_MISSING: Record<string, number> = {
  "zh-cn": 0,
  "zh-tw": 0,
  ja: 0,
  de: 0,
  fr: 0,
  es: 0,
  "pt-br": 0,
  ko: 0,
  ru: 0,
};

function flatten(tree: Record<string, unknown>, prefix = ""): Map<string, unknown> {
  const out = new Map<string, unknown>();
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === "object") {
      for (const [nested, text] of flatten(value as Record<string, unknown>, path))
        out.set(nested, text);
    } else {
      out.set(path, value);
    }
  }
  return out;
}

function walk(dir: string, extensions: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(root, dir))) {
    const path = join(dir, entry);
    if (statSync(join(root, path)).isDirectory()) out.push(...walk(path, extensions));
    else if (extensions.some((extension) => path.endsWith(extension))) out.push(path);
  }
  return out;
}

const flat = Object.fromEntries(
  Object.entries(LOCALES).map(([locale, tree]) => [locale, flatten(tree)]),
);

test("every locale has the same keys as English, up to the recorded debt", () => {
  const english = new Set(flat.en.keys());
  const report = [];
  for (const [locale, messages] of Object.entries(flat)) {
    if (locale === "en") continue;
    const missing = [...english].filter((key) => !messages.has(key));
    report.push(`${locale}: ${missing.length} missing`);
    assert.ok(
      missing.length <= MAX_MISSING[locale],
      `${locale} is missing ${missing.length} key(s), budget is ${MAX_MISSING[locale]}: ${missing.slice(0, 8).join(", ")}`,
    );
  }
  assert.ok(report.length === 9);
});

test("no locale carries keys English does not have", () => {
  const english = new Set(flat.en.keys());
  for (const [locale, messages] of Object.entries(flat)) {
    const stale = [...messages.keys()].filter((key) => !english.has(key));
    assert.deepEqual(stale, [], `${locale} has keys nobody can look up`);
  }
});

test("every key used in the webview exists in English", () => {
  const english = flat.en;
  const files = walk("src/react", [".ts", ".tsx"]);
  const used = new Map<string, string>();
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    for (const match of text.matchAll(/\$t\(\s*['"]([^'"]+)['"]/g)) {
      used.set(match[1], file);
    }
  }
  assert.ok(used.size > 50, "the scan should find the existing call sites");

  const unknown = [...used].filter(([key]) => !english.has(key));
  assert.deepEqual(
    unknown.map(([key, file]) => `${key} (${file})`),
    [],
    "a $t() key with no English message renders the key itself to the user",
  );
});

test("no message is an empty string", () => {
  const empty = [];
  for (const [locale, messages] of Object.entries(flat)) {
    for (const [key, value] of messages) {
      if (typeof value !== "string" || value.trim() === "") empty.push(`${locale}: ${key}`);
    }
  }
  assert.deepEqual(empty, []);
});

test("placeholders survive translation", () => {
  // A translation that drops or renames {count} renders a literal brace group to the user.
  const placeholders = (text: unknown): Set<string> =>
    new Set([...String(text).matchAll(/\{(\w+)\}/g)].map((match) => match[1]));
  const problems = [];
  for (const [locale, messages] of Object.entries(flat)) {
    if (locale === "en") continue;
    for (const [key, value] of messages) {
      const expected = placeholders(flat.en.get(key) ?? "");
      const actual = placeholders(value);
      for (const name of expected) {
        if (!actual.has(name)) problems.push(`${locale} ${key}: missing {${name}}`);
      }
    }
  }
  assert.deepEqual(problems, []);
});

test("i18n guard: the English catalog and real $t call sites stay non-empty", () => {
  // An equality check over two empty sets, or over a handful of leftovers, would stay green
  // while every locale was gone. Put a floor on both sides, well below today's counts.
  const english = flat.en;
  const files = walk("src/react", [".ts", ".tsx"]);
  const used = new Set<string>();
  for (const file of files) {
    const text = readFileSync(join(root, file), "utf8");
    for (const match of text.matchAll(/\$t\(\s*['"]([^'"]+)['"]/g)) used.add(match[1]);
  }
  assert.ok(english.size > 250, `English catalog has only ${english.size} messages`);
  assert.ok(used.size > 120, `only ${used.size} $t call sites were found`);
});
