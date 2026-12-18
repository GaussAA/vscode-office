#!/usr/bin/env node
/**
 * Asynchronous registry visibility check for a released extension version.
 *
 * Release completion is GitHub Release success; Marketplace / Open VSX propagation takes
 * minutes and must not block that report. Run this in the background (or later) to confirm
 * both registries show the version:
 *
 *   pnpm check:registries -- 7.3.2
 *   pnpm check:registries -- 7.3.2 --once
 *   pnpm check:registries -- 7.3.2 --interval=20 --timeout=1200
 *
 * Node's fetch only honours HTTPS_PROXY with --use-env-proxy:
 *   PowerShell: $env:NODE_OPTIONS='--use-env-proxy'; $env:HTTPS_PROXY='http://127.0.0.1:7897'
 *
 * Exit codes: 0 both visible; 1 one/both not visible within timeout (or --once not match);
 * 2 usage error.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXTENSION_ID = "GaussAA.office-viewer-plus";
const OPENVSX_URL = `https://open-vsx.org/api/${EXTENSION_ID}`;
const MARKETPLACE_URL = "https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery";

export function parseOpenVsxVersion(payload) {
  return typeof payload?.version === "string" ? payload.version : null;
}

export function parseMarketplaceVersion(payload) {
  const versions = payload?.results?.[0]?.extensions?.[0]?.versions;
  return Array.isArray(versions) && typeof versions[0]?.version === "string"
    ? versions[0].version
    : null;
}

export async function queryOpenVsx() {
  const url = `${OPENVSX_URL}?cb=${Date.now()}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${response.url}`);
  return parseOpenVsxVersion(await response.json());
}

async function queryMarketplace() {
  const response = await fetch(MARKETPLACE_URL, {
    method: "POST",
    signal: AbortSignal.timeout(20_000),
    headers: {
      accept: "application/json;api-version=7.2-preview.1",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      filters: [
        {
          criteria: [{ filterType: 7, value: EXTENSION_ID }],
          pageNumber: 1,
          pageSize: 1,
        },
      ],
      assetTypes: [],
      flags: 914,
    }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return parseMarketplaceVersion(await response.json());
}

function usage() {
  console.log(`Usage: node scripts/check-registries.mjs [version] [options]

version             expected extension version (default: package.json version)
--once              query once and exit 0 only if both match
--interval=<sec>    poll interval (default 30)
--timeout=<sec>     give up after this many seconds (default 900)
--help              show this text

Set NODE_OPTIONS=--use-env-proxy when HTTPS_PROXY is required.`);
}

function parseArgs(argv) {
  let version;
  let once = false;
  let interval = 30;
  let timeout = 900;
  for (const arg of argv) {
    if (arg === "--") continue; // pnpm forwards the separator literally
    if (arg === "--once") once = true;
    else if (arg === "--help" || arg === "-h") {
      usage();
      process.exit(0);
    } else if (arg.startsWith("--interval=")) {
      interval = Number(arg.slice("--interval=".length));
    } else if (arg.startsWith("--timeout=")) {
      timeout = Number(arg.slice("--timeout=".length));
    } else if (!arg.startsWith("-") && version === undefined) {
      version = arg.replace(/^v/, "");
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!Number.isFinite(interval) || interval <= 0) throw new Error("--interval must be > 0");
  if (!Number.isFinite(timeout) || timeout <= 0) throw new Error("--timeout must be > 0");
  if (version === undefined) {
    const packageJson = JSON.parse(
      readFileSync(new URL("../package.json", import.meta.url), "utf8"),
    );
    version = String(packageJson.version);
  }
  if (!/^\d+\.\d+\.\d+(?:[-+].*)?$/.test(version)) throw new Error(`invalid version: ${version}`);
  return { version, once, interval, timeout };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`check:registries: ${error instanceof Error ? error.message : error}`);
    usage();
    process.exitCode = 2;
    return;
  }
  const { version, once, interval, timeout } = args;
  const deadline = Date.now() + timeout * 1000;
  for (let attempt = 1; ; attempt++) {
    // Query sequentially: some HTTPS proxies mishandle two concurrent CONNECT tunnels and
    // return transient 404/400 for Open VSX (observed with Node's env proxy in this repo).
    let openVsxVersion;
    try {
      openVsxVersion = (await queryOpenVsx()) ?? "missing";
    } catch (error) {
      openVsxVersion = `error(${error instanceof Error ? error.message : error})`;
    }
    let marketplaceVersion;
    try {
      marketplaceVersion = (await queryMarketplace()) ?? "missing";
    } catch (error) {
      marketplaceVersion = `error(${error instanceof Error ? error.message : error})`;
    }
    const stamp = new Date().toISOString();
    console.log(
      `[${stamp}] #${attempt} openvsx=${openVsxVersion ?? "missing"} marketplace=${marketplaceVersion ?? "missing"}`,
    );
    if (openVsxVersion === version && marketplaceVersion === version) {
      console.log(`Both registries show ${version}.`);
      return;
    }
    if (once) {
      console.error(`One or both registries do not show ${version} yet.`);
      process.exitCode = 1;
      return;
    }
    if (Date.now() + interval * 1000 > deadline) {
      console.error(`Timed out after ${timeout}s waiting for both registries to show ${version}.`);
      process.exitCode = 1;
      return;
    }
    await sleep(interval * 1000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`check:registries: ${error instanceof Error ? error.message : error}`);
    process.exitCode = 1;
  });
}
