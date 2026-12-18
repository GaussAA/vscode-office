/**
 * UI verification: build the app, serve it with fake VS Code bridges, drive headless
 * Chrome through Puppeteer, assert the DOM, and write screenshots.
 *
 *   node scripts/ui-verify/runner.mjs                  # assert only; 4 workers by default
 *   node scripts/ui-verify/runner.mjs --workers=2      # 1–4 parallel browser/harness workers
 *   node scripts/ui-verify/runner.mjs --filter=parquet # only matching scenarios
 *   node scripts/ui-verify/runner.mjs --docs           # also refresh docs/screenshots
 *   node scripts/ui-verify/runner.mjs --headed         # watch it run (workers default to 1)
 *
 * `UI_VERIFY_WORKERS` supplies the default worker count (1–4); --workers overrides it.
 * Each worker is a separate process with its own harness, browser, fixtures read, CSP
 * violation log and result file; the parent merges results in declaration order and writes
 * `.ui-verify/last-run.json` once. A filtered run (or one scenario) automatically uses only
 * as many workers as there are scenarios.
 *
 * Through pnpm the flags need the separator: `pnpm verify:ui -- --filter=parquet`.
 */
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchBrowser } from "./browser.mjs";
import { createFixtures, repoRoot } from "./fixtures.mjs";
import { startHarness } from "./harness.mjs";

const MAX_WORKERS = 4;
const rawArgs = process.argv.slice(2);
let filter;
let refreshDocs = false;
let headed = false;
let workersArg;
const unknownArgs = [];

const parseWorkerCount = (value, label) => {
  if (!/^\d+$/.test(String(value)) || Number(value) < 1 || Number(value) > MAX_WORKERS) {
    throw new Error(`${label} must be an integer between 1 and ${MAX_WORKERS}`);
  }
  return Number(value);
};

for (let index = 0; index < rawArgs.length; index++) {
  const arg = rawArgs[index];
  if (arg.startsWith("--filter=")) {
    filter = arg.slice("--filter=".length);
  } else if (arg === "--filter") {
    filter = rawArgs[++index];
  } else if (arg.startsWith("--workers=")) {
    workersArg = parseWorkerCount(arg.slice("--workers=".length), "--workers");
  } else if (arg === "--workers") {
    workersArg = parseWorkerCount(rawArgs[++index], "--workers");
  } else if (arg === "--docs") {
    refreshDocs = true;
  } else if (arg === "--headed") {
    headed = true;
  } else {
    unknownArgs.push(arg);
  }
}

// An ignored argument used to mean a full green run that looked like a filtered one. Never
// silently accept something we did not understand.
if (unknownArgs.length > 0) {
  console.error(`unknown argument(s): ${unknownArgs.join(" ")}`);
  console.error(
    `usage: runner.mjs [--docs] [--headed] [--filter=<substring>] [--workers=1..${MAX_WORKERS}]`,
  );
  process.exitCode = 1;
  process.exit();
}
if (filter === undefined && rawArgs.includes("--filter")) {
  console.error("--filter needs a value, e.g. --filter=parquet");
  process.exitCode = 1;
  process.exit();
}

const shotsDir = join(repoRoot, ".ui-verify", "shots");
const docsDir = join(repoRoot, "docs", "screenshots");
const lastRunFile = join(repoRoot, ".ui-verify", "last-run.json");
mkdirSync(shotsDir, { recursive: true });

let settingsWorkers;
try {
  settingsWorkers =
    workersArg ??
    (process.env.UI_VERIFY_WORKERS
      ? parseWorkerCount(process.env.UI_VERIFY_WORKERS, "UI_VERIFY_WORKERS")
      : headed
        ? 1
        : Math.min(MAX_WORKERS, Math.max(1, availableParallelism())));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
  process.exit();
}

import { expect, unexpected } from "./helpers.mjs";

import json from "./scenarios/json.mjs";
import jsonl from "./scenarios/jsonl.mjs";
import jsonlMedia from "./scenarios/jsonl-media.mjs";
import jsonlIndexing from "./scenarios/jsonl-indexing.mjs";
import compare from "./scenarios/compare.mjs";
import parquetA11y from "./scenarios/parquet-a11y.mjs";
import parquetFrames from "./scenarios/parquet-frames.mjs";
import parquetMotion from "./scenarios/parquet-motion.mjs";
import parquetColumnJump from "./scenarios/parquet-column-jump.mjs";
import parquetSurfaces from "./scenarios/parquet-surfaces.mjs";
import parquetTabOrder from "./scenarios/parquet-tab-order.mjs";
import parquetBasics from "./scenarios/parquet-basics.mjs";
import parquetMedia from "./scenarios/parquet-media.mjs";
import parquetGrid from "./scenarios/parquet-grid.mjs";
import parquetRequestGuard from "./scenarios/parquet-request-guard.mjs";
import requestGuardSearch from "./scenarios/request-guard-search.mjs";
import other from "./scenarios/other.mjs";

const scenarios = [
  ...json,
  ...jsonl,
  ...jsonlMedia,
  ...jsonlIndexing,
  ...parquetBasics,
  ...parquetMedia,
  ...parquetGrid,
  ...parquetSurfaces,
  ...parquetMotion,
  ...parquetColumnJump,
  ...parquetA11y,
  ...parquetTabOrder,
  ...parquetFrames,
  ...parquetRequestGuard,
  ...requestGuardSearch,
  ...compare,
  ...other,
];

const selected = scenarios.filter((scenario) => !filter || scenario.name.includes(filter));
if (selected.length === 0) {
  console.error(`no scenario matches --filter=${filter}`);
  process.exitCode = 1;
  process.exit();
}

const workerIndexEnv = process.env.UI_VERIFY_WORKER_INDEX;
const workerIndex = workerIndexEnv === undefined ? null : Number(workerIndexEnv);
const workerCount = Math.min(settingsWorkers, selected.length);
const isWorkerProcess = workerIndex !== null;

/** Run a list of scenarios with one harness + one browser; returns result rows. */
async function runScenarios(runList) {
  const fixtures = createFixtures(join(repoRoot, ".ui-verify"));
  const harness = await startHarness(fixtures);
  let browser;
  const results = [];
  try {
    browser = await launchBrowser({ headless: !headed });
    for (const scenario of runList) {
      const started = Date.now();
      const context = {
        page: browser,
        base: harness.url,
        setReducedMotion: browser.setReducedMotion,
        press: browser.press,
        frames: browser.frames,
        clearFrames: browser.clearFrames,
        setViewport: browser.setViewport,
        stats: async () => (await fetch(`${harness.url}/stats`)).json(),
      };
      browser.clearViolations();
      try {
        const detail = await scenario.run(context);
        const violations = unexpected(browser.violations());
        expect(violations.length === 0, `CSP violation: ${violations[0] ?? ""}`);
        await browser.screenshot(join(shotsDir, `${scenario.name}.png`));
        if (refreshDocs && scenario.docs) {
          copyFileSync(join(shotsDir, `${scenario.name}.png`), join(docsDir, scenario.docs));
        }
        results.push({ name: scenario.name, ok: true, detail, ms: Date.now() - started });
      } catch (error) {
        // Page-level exceptions are the single most useful thing when a scenario times out,
        // and they were being collected but never reported.
        const pageErrors = unexpected(browser.exceptions()).slice(0, 2);
        const detail = pageErrors.length
          ? `${error.message} | page errors: ${pageErrors.join(" ; ")}`
          : error.message;
        results.push({ name: scenario.name, ok: false, detail, ms: Date.now() - started });
        // Keep the screen even when the scenario failed — a red run is exactly when a
        // screenshot is worth looking at.
        try {
          await browser.screenshot(join(shotsDir, `${scenario.name}.FAILED.png`));
        } catch {
          // a page that cannot be captured is part of the failure, not a new one
        }
      } finally {
        await browser.resetViewport();
      }
    }
  } finally {
    if (browser) await browser.close();
    await harness.close();
  }
  return results;
}

function shard(list, index, count) {
  return list.filter((_scenario, position) => position % count === index);
}

function printSummary(results) {
  for (const result of results) {
    const mark = result.ok ? "PASS" : "FAIL";
    console.log(
      `${mark}  ${result.name.padEnd(38)} ${String(result.ms).padStart(5)}ms  ${result.detail}`,
    );
  }
  const failures = results.filter((result) => !result.ok).length;
  console.log(`\n${results.length - failures}/${results.length} scenarios passed`);
  if (failures > 0) {
    console.log("\nFailed:");
    for (const result of results) {
      if (!result.ok) console.log(`  ${result.name}: ${result.detail}`);
    }
  }
  return failures;
}

function writeLastRun(
  results,
  total = scenarios.filter((s) => !filter || s.name.includes(filter)).length,
) {
  const failures = results.filter((result) => !result.ok).length;
  try {
    mkdirSync(join(repoRoot, ".ui-verify"), { recursive: true });
    writeFileSync(
      lastRunFile,
      `${JSON.stringify({ at: new Date().toISOString(), passed: results.length - failures, total, results }, null, 2)}\n`,
    );
  } catch {
    // reporting is a convenience; never turn a reporting failure into a red gate
  }
}

function spawnWorker(index, count, resultFile) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), ...rawArgs], {
      cwd: repoRoot,
      env: {
        ...process.env,
        UI_VERIFY_WORKERS: String(count),
        UI_VERIFY_WORKER_INDEX: String(index),
        UI_VERIFY_RESULT_FILE: resultFile,
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    let error;
    child.on("error", (cause) => {
      error = cause;
    });
    child.on("close", (code) => {
      let results = null;
      try {
        const parsed = JSON.parse(readFileSync(resultFile, "utf8"));
        if (Array.isArray(parsed.results)) results = parsed.results;
      } catch {
        // Missing/unreadable result file: surface as a synthetic failure below.
      }
      resolve({ index, code, error, results });
    });
  });
}

async function main() {
  // Worker process: run its round-robin shard and hand the result rows back to the parent.
  if (isWorkerProcess) {
    if (!Number.isInteger(workerIndex) || workerIndex < 0 || workerIndex >= workerCount) {
      throw new Error(`invalid worker index ${workerIndexEnv}`);
    }
    const shardList = shard(selected, workerIndex, workerCount);
    const results = await runScenarios(shardList);
    const resultFile = process.env.UI_VERIFY_RESULT_FILE;
    if (resultFile) {
      writeFileSync(resultFile, `${JSON.stringify({ results })}\n`);
    }
    process.exitCode = results.some((result) => !result.ok) ? 1 : 0;
    return;
  }

  if (workerCount > 1) {
    // Build the shared fixtures once before browsers start; workers read the same cache.
    createFixtures(join(repoRoot, ".ui-verify"));
    const resultDir = join(repoRoot, ".ui-verify", `workers-${process.pid}`);
    mkdirSync(resultDir, { recursive: true });
    console.log(`Running ${selected.length} UI scenarios with ${workerCount} workers…`);
    try {
      const outcomes = await Promise.all(
        Array.from({ length: workerCount }, (_, index) => {
          const resultFile = join(resultDir, `worker-${index}.json`);
          return spawnWorker(index, workerCount, resultFile);
        }),
      );
      const byName = new Map();
      for (const outcome of outcomes) {
        if (outcome.results) {
          for (const result of outcome.results) byName.set(result.name, result);
        }
        // A worker that dies after writing a failed scenario still reports its rows; one
        // that dies before writing anything becomes a visible synthetic failure.
        if (
          outcome.error ||
          (outcome.code !== 0 && !outcome.results?.some((result) => !result.ok))
        ) {
          const detail = outcome.error
            ? `worker failed: ${outcome.error.message}`
            : `worker exited ${outcome.code} without a failed scenario row`;
          byName.set(`worker-${outcome.index + 1}`, {
            name: `worker-${outcome.index + 1}`,
            ok: false,
            detail,
            ms: 0,
          });
        }
      }
      const results = selected.map((scenario) => byName.get(scenario.name)).filter(Boolean);
      // Any selected scenario missing from all shards is a failed worker result, never a
      // silent skip (e.g. a worker killed before it wrote its file).
      for (const scenario of selected) {
        if (!byName.has(scenario.name)) {
          results.push({
            name: scenario.name,
            ok: false,
            detail: "scenario did not run (worker result missing)",
            ms: 0,
          });
        }
      }
      // Preserve declaration order even when a synthetic worker row is present.
      results.sort((left, right) => {
        const leftIndex = selected.findIndex((scenario) => scenario.name === left.name);
        const rightIndex = selected.findIndex((scenario) => scenario.name === right.name);
        return (
          (leftIndex < 0 ? Number.MAX_SAFE_INTEGER : leftIndex) -
          (rightIndex < 0 ? Number.MAX_SAFE_INTEGER : rightIndex)
        );
      });
      const failed = printSummary(results);
      writeLastRun(results, selected.length);
      process.exitCode = failed === 0 ? 0 : 1;
    } finally {
      rmSync(resultDir, { recursive: true, force: true });
    }
    return;
  }

  const shardList = isWorkerProcess ? shard(selected, workerIndex, workerCount) : selected;
  const results = await runScenarios(shardList);
  const failed = printSummary(results);
  writeLastRun(results, selected.length);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
