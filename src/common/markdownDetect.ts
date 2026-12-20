/**
 * Does a string value read as Markdown?
 *
 * Readme/text columns are free-form strings, not a typed Markdown column, so this is a
 * deliberately small, prefix-only content heuristic. Strong signals stand on their own
 * (YAML front matter, ATX headings, fences, tables, links/images, blockquotes); weaker ones
 * (single bullets, bold, inline code, ordered lists, rules) need two points together so an
 * ordinary sentence with one backtick or one dash is not turned into rendered HTML.
 * Shared by the parquet and JSONL value panels.
 */

/** Detection only reads a prefix; a README's structure is visible long before 64 KiB. */
export const MARKDOWN_SCAN_LIMIT = 65_536;

const FRONTMATTER = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;

/** Length of the leading YAML front matter block, or 0 when the text does not start with one. */
export function leadingFrontmatterLength(value: string): number {
  if (!value.startsWith("---")) return 0;
  const match = FRONTMATTER.exec(value.slice(0, MARKDOWN_SCAN_LIMIT));
  return match?.[0].length ?? 0;
}

export function looksLikeMarkdown(value: string): boolean {
  if (typeof value !== "string" || value.length === 0) return false;
  const text = value.slice(0, MARKDOWN_SCAN_LIMIT);
  if (!text.trim()) return false;
  if (leadingFrontmatterLength(text) > 0) return true;

  let score = 0;
  // Strong, unambiguous Markdown constructs.
  if (/^#{1,6}[ \t]+\S/m.test(text)) score += 2;
  if (/^(?:```|~~~)/m.test(text)) score += 2;
  if (/^>[ \t]+\S/m.test(text)) score += 2;
  if (/!\[[^\]\n]*\]\([^)\n]+\)/.test(text)) score += 2;
  if (/\[[^\]\n]+\]\([^)\n]+\)/.test(text)) score += 2;
  if (/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*\|[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/m.test(text)) score += 2;

  // Weaker constructs: one alone may be prose, two together are Markdown habit.
  const bullets = (text.match(/^[ \t]*[-*+][ \t]+\S/gm) ?? []).length;
  if (bullets >= 2) score += 2;
  else if (bullets === 1) score += 1;
  if (/^[ \t]*\d+\.[ \t]+\S/m.test(text)) score += 1;
  if (/\*\*[^*\n]+\*\*|__[^_\n]+__/.test(text)) score += 1;
  if (/`[^`\n]+`/.test(text)) score += 1;
  if (/^[ \t]*(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/m.test(text)) score += 1;
  return score >= 2;
}
