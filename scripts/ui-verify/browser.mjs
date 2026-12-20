/**
 * Browser driver for the UI verification suite.
 *
 * This used to be a hand-written Chrome DevTools Protocol client whose header said
 * "No puppeteer: the repo already needs Chrome for nothing". That was false: `puppeteer-core`
 * is a *runtime* dependency (the Markdown export path launches Chrome with it), and
 * `@puppeteer/browsers` comes with it. So the suite now uses the same driver the product
 * uses, and the two hand-maintained "where is Chrome installed" tables collapse into one.
 *
 * `findBrowser()` still prefers an explicit `CHROME_PATH` / known location, because CI images
 * and developer machines both like deterministic answers, and falls back to
 * `computeSystemExecutablePath` for the platforms we have no entry for.
 */
import { Browser, ChromeReleaseChannel, computeSystemExecutablePath } from "@puppeteer/browsers";
import { existsSync } from "node:fs";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CANDIDATES = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
];

export function findBrowser() {
  const explicit = CANDIDATES.find((candidate) => candidate && existsSync(candidate));
  if (explicit) return explicit;
  try {
    return computeSystemExecutablePath({
      browser: Browser.CHROME,
      channel: ChromeReleaseChannel.STABLE,
    });
  } catch {
    return null;
  }
}

export async function launchBrowser({ headless = true, width = 1500, height = 850 } = {}) {
  const executablePath = findBrowser();
  if (!executablePath) {
    throw new Error("No Chrome or Edge found. Set CHROME_PATH to a Chromium-based browser.");
  }

  const browser = await puppeteer.launch({
    executablePath,
    headless,
    defaultViewport: { width, height },
    args: [
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      // CI containers: the sandbox needs privileges the runner lacks, and /dev/shm is
      // small enough that Chrome dies before it paints anything.
      ...(process.platform === "linux"
        ? ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"]
        : []),
    ],
  });

  const page = await browser.newPage();
  let viewportChanged = false;

  // Interaction smoothness has to be measurable or "it feels fast" is the only evidence
  // (ADR-0022). Measured as **frame gaps**, not as `longtask` entries: `PerformanceObserver`
  // advertises `longtask` here but never delivers one — a deliberate 120 ms stall produced zero
  // entries while `supportedEntryTypes` listed the type. A rAF loop that records deltas over
  // 50 ms catches the same jank (including layout and paint) and is what actually fires.
  await page.evaluateOnNewDocument(() => {
    window.__dshFrames = { longFrames: [], loafs: [], started: Date.now() };
    let last = performance.now();
    const tick = (now) => {
      const delta = now - last;
      if (delta >= 50) {
        window.__dshFrames.longFrames.push({
          start: Math.round(now - delta),
          duration: Math.round(delta),
        });
      }
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.__dshFrames.loafs.push({
            start: Math.round(entry.startTime),
            duration: Math.round(entry.duration),
            blocking: Math.round(entry.blockingDuration ?? 0),
          });
        }
      }).observe({ type: "long-animation-frame", buffered: true });
    } catch {
      // Older Chromium: the frame-gap loop above is the primary signal anyway.
    }
  });

  // Uncaught page errors are evidence too: a view that throws while mounting is broken
  // even if the DOM looks present.
  const exceptions = [];
  // CSP violations do NOT reach `page.on('console')` — Chrome emits them through the `Log`
  // domain with source `security`, which Puppeteer does not forward. Without this session
  // the policy check silently passes no matter how broken the policy is (verified: removing
  // `'unsafe-inline'` from `style-src` went from red to green when this moved to Puppeteer).
  const violations = [];
  page.on("pageerror", (error) => {
    exceptions.push(error?.message ?? String(error));
  });
  const session = await page.createCDPSession();
  await session.send("Log.enable");
  // A slower machine is the usual reason a scenario passes locally and fails in CI, and it is
  // not reproducible by running the suite again. `UI_VERIFY_CPU=8` throttles this browser the
  // way a loaded runner slows one down, so the flake can be made to happen on purpose.
  const cpuRate = Number(process.env.UI_VERIFY_CPU ?? 0);
  if (cpuRate > 1) {
    await session.send("Emulation.setCPUThrottlingRate", { rate: cpuRate });
  }
  session.on("Log.entryAdded", ({ entry }) => {
    const text = entry?.text ?? "";
    if (entry?.source === "security" || /Content Security Policy/i.test(text)) {
      violations.push(text);
    }
  });

  return {
    navigate: async (url) => {
      await page.goto(url, { waitUntil: "domcontentloaded" });
    },
    /**
     * Emulate the `prefers-reduced-motion` user preference before navigating. The media query is
     * read at module scope in two places (CSS custom properties and antd's `motion` token), so
     * this has to be set before `goto`, not after.
     */
    setReducedMotion: async (reduce) => {
      await page.emulateMediaFeatures([
        { name: "prefers-reduced-motion", value: reduce ? "reduce" : "no-preference" },
      ]);
    },
    /**
     * A real key press, not a dispatched event.
     *
     * `dispatchEvent(new KeyboardEvent("Tab"))` does not move focus — the browser moves focus
     * from `keydown` handled by the compositor. A keyboard-reachability scenario built on
     * synthetic events would pass while a real user is stuck, which is the worst kind of green.
     */
    press: (key) => page.keyboard.press(key),
    /**
     * A real wheel gesture. Synthetic `WheelEvent`s do not move rc-virtual-list: its handler
     * reads the browser's trusted event stream, so horizontal-scroll scenarios need the
     * compositor's wheel path.
     */
    wheel: async (deltaX, deltaY, x, y) => {
      await page.mouse.move(x, y);
      await page.mouse.wheel({ deltaX, deltaY });
    },
    /** Park the pointer outside the grid so CSS `:hover` stops layering over a measurement. */
    moveMouse: (x, y) => page.mouse.move(x, y),
    /** A real pointer drag (trusted events), for splitters whose capture depends on the browser. */
    drag: async (fromX, fromY, toX, toY) => {
      await page.mouse.move(fromX, fromY);
      await page.mouse.down();
      await page.mouse.move(toX, toY, { steps: 8 });
      await page.mouse.up();
    },
    /** Long frames (rAF gaps ≥ 50 ms) and long animation frames since the page started. */
    frames: () =>
      page.evaluate(
        `JSON.stringify(window.__dshFrames ?? { longFrames: [], loafs: [], started: null })`,
      ),
    clearFrames: () =>
      page.evaluate(`(() => {
        window.__dshFrames.longFrames.length = 0;
        window.__dshFrames.loafs.length = 0;
        window.__dshFrames.started = Date.now();
        return true;
      })()`),
    /**
     * Resize the viewport. The page size is a function of the window, so "the window changed"
     * is a user action some regressions only show under. The runner restores the default after
     * every scenario, so a scenario cannot leak its size into the next one.
     */
    setViewport: async (viewportWidth, viewportHeight) => {
      viewportChanged = true;
      await page.setViewport({ width: viewportWidth, height: viewportHeight });
    },
    resetViewport: async () => {
      if (!viewportChanged) return;
      viewportChanged = false;
      await page.setViewport({ width, height });
    },
    evaluate: (expression) => page.evaluate(expression),
    /** Dedicated workers currently owned by this page, for the worker-decode assertion. */
    workers: () => page.workers(),
    screenshot: async (file) => {
      await page.screenshot({ path: file });
    },
    // 15s, not 8s: the suite runs right after a full VS Code smoke run, and on a loaded
    // machine the antd tree occasionally took >8s to mount (one observed 30s scenario during
    // which every wait was cut short). The diagnostics below are what makes a real hang
    // distinguishable from a slow machine.
    waitFor: async (expression, timeoutMs = 15000) => {
      const started = Date.now();
      const deadline = started + timeoutMs;
      while (Date.now() < deadline) {
        if (await page.evaluate(expression)) return true;
        await sleep(120);
      }
      // The caller's assertion message says *what* did not happen; this line says *which*
      // expression and for how long. Without it a flake leaves no trace of the wait itself.
      console.warn(
        `[ui-verify] waitFor timed out after ${Date.now() - started}ms: ${expression.replace(/\s+/g, " ").slice(0, 160)}`,
      );
      return false;
    },
    sleep,
    exceptions: () => [...exceptions],
    violations: () => [...violations],
    clearViolations: () => {
      violations.length = 0;
    },
    clearExceptions: () => {
      exceptions.length = 0;
    },
    close: async () => {
      try {
        await browser.close();
      } catch {
        // a browser that already died is a closed browser
      }
    },
  };
}
