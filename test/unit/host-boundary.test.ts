import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/**
 * Stage 2 boundary guards. These are not style preferences: each removed item used to be a
 * contradictory shipped surface (YAML/XML language services including an XML formatter, an icon
 * theme nobody consumed, a host l10n shell with zero calls) or a release bypass. They must not
 * quietly return without a new decision and a real test.
 */

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  l10n?: string;
  dependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  contributes?: { iconThemes?: unknown };
};

test("host boundary: legacy editing/theme/l10n shells and the publish bypass stay deleted", () => {
  assert.equal(manifest.l10n, undefined, "package.json must not ship an l10n shell");
  assert.equal(
    manifest.contributes?.iconThemes,
    undefined,
    "package.json must not contribute an icon theme",
  );
  assert.equal(
    manifest.scripts?.publish,
    undefined,
    "package.json must not provide a local publish script that skips OIDC/preflight",
  );
  assert.equal(manifest.dependencies?.yaml, undefined, "yaml language service dependency is gone");
  assert.equal(
    manifest.dependencies?.["xml-formatter"],
    undefined,
    "XML formatting was an editing path and is gone",
  );
  for (const removed of [
    "l10n",
    "icons",
    "theme",
    "src/provider/yaml",
    "src/provider/xml",
    "src/service/icon",
    "scripts/l10n",
  ]) {
    assert.equal(existsSync(join(root, removed)), false, `${removed} must stay removed`);
  }
  assert.equal(existsSync(join(root, "image/logo.png")), true, "the current package icon stays");
});

test("host boundary: no vscode.l10n call or i18n helper survives in host source", () => {
  const offenders: string[] = [];
  const walk = (relative: string) => {
    for (const entry of readdirSync(join(root, relative), { withFileTypes: true })) {
      const path = `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (path !== "src/react") walk(path);
      } else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        const text = readFileSync(join(root, path), "utf8");
        if (/\bvscode\.l10n\b|\bi18n\s*\(/.test(text)) offenders.push(path);
      }
    }
  };
  walk("src");
  assert.deepEqual(offenders, [], "host-side l10n shell calls reappeared");
});
