import assert from "node:assert/strict";
import test from "node:test";
import {
  leadingFrontmatterLength,
  looksLikeMarkdown,
} from "@/react/view/parquet/parquetMarkdownDetect";

test("markdown detect: frontmatter and strong block constructs", () => {
  const frontmatter = "---\nlicense: mit\ntags:\n- text\n---\n\n# Title\n";
  assert.ok(looksLikeMarkdown(frontmatter));
  assert.ok(
    frontmatter.slice(leadingFrontmatterLength(frontmatter)).trimStart().startsWith("# Title"),
  );
  assert.equal(looksLikeMarkdown("## Section\n\nBody"), true);
  assert.equal(looksLikeMarkdown("```ts\nconst x = 1;\n```"), true);
  assert.equal(looksLikeMarkdown("> quoted line"), true);
  assert.equal(looksLikeMarkdown("| A | B |\n| --- | --- |\n| 1 | 2 |"), true);
  assert.equal(looksLikeMarkdown("see [docs](https://example.com)"), true);
  assert.equal(looksLikeMarkdown("![logo](https://example.com/logo.png)"), true);
});

test("markdown detect: weak syntax needs a second habit", () => {
  assert.equal(looksLikeMarkdown("- one\n- two"), true);
  assert.equal(looksLikeMarkdown("- a single dash sentence"), false);
  assert.equal(looksLikeMarkdown("Use `code` in prose"), false);
  assert.equal(looksLikeMarkdown("Use `code` and **bold**"), true);
  assert.equal(looksLikeMarkdown("A **bold** statement."), false);
  assert.equal(looksLikeMarkdown("1. first\n2. second"), false); // ordered-list marker alone is one weak point
  assert.equal(looksLikeMarkdown("1. first\n2. second\n**bold**"), true);
});

test("markdown detect: plain prose, URLs and malformed markers stay text", () => {
  assert.equal(looksLikeMarkdown(""), false);
  assert.equal(looksLikeMarkdown("   \n\t"), false);
  assert.equal(looksLikeMarkdown("Taken from: https://huggingface.co/datasets/foo"), false);
  assert.equal(looksLikeMarkdown("This is #1 and has a - dash."), false);
  assert.equal(looksLikeMarkdown("C# is a language"), false);
  assert.equal(looksLikeMarkdown("#hashtag is not a heading"), false);
  assert.equal(looksLikeMarkdown("plain text with a | pipe"), false);
});

test("markdown detect: frontmatter must close", () => {
  assert.equal(leadingFrontmatterLength("---\nlicense: mit\n# Title"), 0);
  assert.equal(looksLikeMarkdown("---\nlicense: mit\n# Title"), true); // heading still detects it
  assert.equal(looksLikeMarkdown("---\nlicense: mit\ntext"), false);
});
