# Performance gate

`pnpm verify:perf` runs the built viewers in headless Chrome **and the JSONL / JSON / parquet
profile host services in Node** and asserts fourteen numbers that used to be catastrophic and
invisible:

| invariant                                               | budget                                                    | why it exists                                                                                                                                                                                                                               |
| ------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| first paint reads at most 1.25x the file                | measured ~1.04x (1M rows), ~1.10x (small)                 | the viewer issues the visible page and its prefetch back to back; without in-flight deduplication in the range cache that is 2.04x the file                                                                                                 |
| a heavy file's first paint reads only its opening group | ≤ 8 MB and < 25% of the file; measured 0.50 MB of 48.8 MB | fixed 5,000-row chunks fetched and decoded the next ~50 MB group before the first page painted (ADR-0036); adaptive chunks and the 48 MB prefetch gate must keep the first paint inside the small opening group                             |
| a whole-file search is one pass                         | 1M rows < 12 s, 200k x 60 cols < 12 s                     | the old per-5000-row-batch loop re-decoded the data page containing each batch: ~28 s for 1M rows, ~40 s for 200k x 60. The scan now runs in the host (ADR-0031); the page only waits for the reply                                         |
| a scoped search reads only its columns                  | one column x 200k rows < 2.5 s                            | scanning all 60 columns just because the user narrowed the scope would hide the regression behind a still-fast file. Measured 368–578 ms for `s29` of the wide fixture; full scan is ~3.8 s                                                 |
| a page turn on 60 columns stays usable                  | best of 3: warm < 2 s, cold < 5 s                         | idle: 210 ms warm (render of 3,000 cells), 520 ms cold (one decoded data page per column). Loose on purpose — load inflates samples 2-4x, and the regression this catches is 5-10x                                                          |
| a JSONL directory window stays in budget                | 80 MB / 40 lines: ≤ 3 rows, < 1.5 s                       | a 500-line request without the 4 MB byte budget parses all 40 × 2 MB lines before the first row; measured 15 ms / 1 row                                                                                                                     |
| a whole-file JSONL search is one pass                   | 200k lines < 5 s, `scanned == total`                      | the line window per turn must stay byte-bounded; a per-batch re-read or an unbounded window shows up as an order-of-magnitude jump. Measured 0.3–0.5 s                                                                                      |
| a 100 MB JSON array is indexed, not parsed              | index < 6 s, window < 2 s, search < 8 s                   | a `JSON.parse` of the whole file would allocate hundreds of MB and block the host; the scanner must only record boundaries and parse the 100 records in the requested window. Measured 1.37 s / 3 ms / 114 ms on 91.6 MB and 50,000 records |
| a column profile reads the footer, not the file         | ≤ 256 KB read, < 300 ms                                   | the 4.3 MB fixture decodes whole in ~1.5 s, so a wall-clock budget alone accepts a full decode; hyparquet's default tail fetch is 512 KB, so dropping the explicit 8-byte probe also fails here. Measured 5 ms / 5.7 KB of 4.3 MB           |
| scanning one column reads one column                    | 200k rows < 2 s, read < ½ the file                        | the scan is the half that decodes, so the invariant is one column's chunks rather than the whole row. Measured 287 ms / 178 KB of 4.3 MB, 500 distinct values, 15,385 nulls skipped                                                         |
| comparing two files reads two footers                   | < 300 ms, read < 256 KB                                   | a comparison is two profiles plus a pure diff; decoding either file would show up in the byte count long before the clock. Measured 5 ms / 5,988 bytes for a 1M-row file against a 100k-row file                                            |

It is separate from `pnpm verify:ui` on purpose: that suite answers "does the DOM look
right" with small fixtures; this one answers "what did it cost" with large files, and byte
counts — not DOM assertions — are the evidence.

## How it works

```
scripts/perf/
├── runner.mjs         scenarios + budgets + CLI (exit code is the gate)
├── jsonl.mjs          the two JSONL Node-only checks; bundles the host services with esbuild
├── json.mjs           the JSON array index/window/search check; bundles jsonPreview.ts
├── parquet-profile.mjs profile, column scan and two-file compare; bundles the host services
├── expect.mjs         the assertion primitive shared by the scenario modules
├── harness.mjs        HTTP server: built HTML from out/webview, fake bridge, Range + byte counting
└── fixtures.mjs       generates the two ONE-ROW-GROUP parquet files, the TEN-ROW-GROUP profile
                       file, plus the JSONL fixtures (40 × 2 MB lines, 200k log lines) and the
                       100 MB JSON array into .perf/
```

`flat` and `wide` are written with a single row group, which is what PyArrow produces by default
(`_DEFAULT_ROW_GROUP_SIZE = 1024 * 1024` rows). That shape is where the difference between
"read the pages you need" and "read the row group" is largest, so it is the shape the gate
measures. `profile` is the opposite shape on purpose: ten row groups, which is what polars
(512² rows) and DuckDB (122 880) emit, and the only shape in which row-group statistics can be
aggregated at all. The server counts **bytes served**, which is the number that matters for a
remote workspace; the in-page stopwatch (`window.__bench.t0` → `ready`, two frames after the first
row paints) keeps DevTools round-trip time out of the duration.

The profile check is host-side for the opposite reason: ADR-0020 moved the first parquet
capability into the host, so it never touches the browser. It asserts the **bytes the host read**
rather than the duration, because the fixture is small enough that a full decode fits any
reasonable wall-clock budget.

The JSONL checks are host-side on purpose: indexing, window parsing and the whole-file scan
happen in the extension host, so the browser harness cannot see them. The JSONL module bundles
`jsonlFile.ts`, `jsonlSession.ts` and `entryFormat.ts` with esbuild into a temp directory and
imports the ESM output. The window check asserts the **returned row count** (≤3 for 2 MB
lines), not only time: that is the deterministic proof that the 4 MB budget is applied.

The JSON check bundles `jsonPreview.ts` and reads the 91.6 MB fixture once. It asserts the
record count, the 100-record window size, the last-record match and the scanned character
count, so a whole-file `JSON.parse` or a per-record re-scan fails on both time and result
shape, not only on a stopwatch.

## Commands

```bash
pnpm build             # required: the harness serves out/webview
pnpm verify:perf       # assert
pnpm verify:perf --all           # also print fixture sizes
pnpm verify:perf --filter=search # only matching scenarios
pnpm verify:perf --headed        # watch it run
```

Fixtures are cached in `.perf/` (gitignored), so a warm run costs nothing.

## Reading a failure

The message names the usual cause, because both budgets fail for exactly one reason:

- **first paint over budget** → duplicate in-flight range requests. Check that
  `rangeBackedBuffer`'s `inFlight` map is still consulted before `fetch`, and that the viewer
  still opens one source per document rather than two.
- **search over budget** → something is reading per batch again. `src/service/parquetSearch.ts`
  must walk each column once via `parquetRead`'s `onPage`; a `parquetReadObjects` call inside a
  row loop is the regression. A scoped search must also filter `info.columns` to the requested
  positions, never scan the rest.
- **scoped search over budget** → the `columns` option stopped being passed through. Check
  `src/provider/parquetHandlers.ts` (`columns: requested`) and the UI's scope mapping; one
  selected column must not expand to every column.
- **JSONL window over rows** → the byte budget stopped being applied. Check
  `JsonlSession.readRange`'s `advance(from, lines, bytes)` call and `JsonlFile.advance`: a
  request for 500 lines must still return only what fits in 4 MB (one line here).
- **JSONL search over budget** → the per-turn window grew back to a line count with no byte
  bound, or a batch re-decodes the same lines. Check `JSONL_SEARCH_BYTE_BUDGET` and
  `JsonlSession.search`'s `advance` call.
- **JSON index/window/search over budget** → the top-level array is being parsed whole, or
  `recordsInWindow`/`search` is re-parsing records. Check that `indexJsonArray` only records
  boundaries, and that `JsonPreviewSession.recordsInWindow` parses at most 100 records.

Both were verified by mutation: deleting the `inFlight` lookup takes first paint to 2.10x
(FAIL), and restoring the per-batch search takes the 1M-row scan to ~28 s (FAIL, budget
12 s). The timing budgets are deliberately loose — search time on one machine varies by ~2x
run to run — because the regression being guarded is an order of magnitude, not a few
percent. If a change makes a scan legitimately slower (more columns decoded per row, say),
raise the budget in the same commit and say why.

## Interaction frames

ADR-0022 defines "smooth" as something measured, so `verify:ui` records **frame gaps** during
paging, scrolling and selecting on the 250k-row fixture, and fails above a ceiling:

| scenario                     | fixture                         | baseline (3 local + 2 CI rounds) | ceiling       |
| ---------------------------- | ------------------------------- | -------------------------------- | ------------- |
| `parquet-frames-paging`      | 5 page turns                    | 0 gaps ≥ 50 ms                   | 1 gap, 150 ms |
| `parquet-frames-scroll`      | horizontal travel + PageDown ×5 | 0 gaps ≥ 50 ms                   | 1 gap, 150 ms |
| `parquet-frames-select`      | 20 cell selections              | 0 gaps ≥ 50 ms                   | 1 gap, 150 ms |
| `jsonl-frames-select`        | 20 entry switches               | 0 gaps ≥ 50 ms                   | 1 gap, 150 ms |
| `jsonl-frames-expand`        | 3 subtree expands               | 0 gaps ≥ 50 ms                   | 1 gap, 150 ms |
| `jsonl-frames-panel`         | open a 5,000-char value panel   | 0 gaps ≥ 50 ms                   | 1 gap, 150 ms |
| `json-preview-frames-record` | 20 record switches              | 0 gaps in 4 of 5 runs            | 1 gap, 150 ms |

The four JSONL/JSON rows come from ADR-0030: they reuse the same rAF collector, and their
ceilings were set after five local runs (one run recorded a single 50 ms gap on record
switching, inside the ceiling). The only direction from here is down.

The ceiling was set **after** five runs agreed on zero: one gap under 150 ms is tolerated for a
GC pause, anything beyond is an order-of-magnitude regression. ADR-0022 decision 4 says the only
direction from here is down — when the numbers stay at zero for another few rounds, tighten.

Measured as `requestAnimationFrame` deltas over 50 ms, **not** as `longtask` entries:
`PerformanceObserver` advertises `longtask` in this Chromium and then never delivers one — a
deliberate 120 ms stall produced zero entries while `supportedEntryTypes` listed the type. A
collector that reports nothing is indistinguishable from a viewer with no jank, so
`parquet-frames-observer` blocks the main thread on purpose and fails unless the gap is recorded.
That scenario is the reason the other three mean anything.

Three preconditions keep the numbers honest, and each one has already caught a real mistake while
this was being built: the right fixture (pager says 250,000), the collector alive (the self-check),
and the interaction actually moving the view.

**Verified by mutation:** adding a 200 ms stall to the paging scenario fails with
`1 frame gap(s), longest 183 ms (ceiling 1 gap / 150 ms)` — the gate reports the measured gap, not
just a verdict.

## What is not gated

- **Page turns on wide tables (~0.5 s after the fix).** Prefetching the next page used to
  start in the same tick as the visible page, so a cache hit on a 60-column file took 1.2-1.9 s
  instead of 0.5 s: decoding the next page (one data page per column, ~1.2 s) ran on the same
  thread as the render of the current one. The prefetch is idle-scheduled now
  (`requestIdleCallback`, 1.5 s timeout) and the measured turn drops to ~0.5 s. The remaining
  half-second is antd rendering 50 x 60 cells; a virtual table would cut it further, at the
  cost of the DOM shape several UI scenarios assert on. Not gated because a budget there sits
  inside run-to-run noise (~2x on a loaded machine) while the regression it would guard is
  only 2-3x.
- **Parquet row virtualisation: shipped, after moving the suite with it.** antd's `virtual`
  table renders the ~22 rows the viewport holds instead of all 50, which halved the warm page
  turn (210 → 111 ms) and left the cold one decode-bound (632 ms, unchanged). The price was a
  DOM shape change — a div-based list instead of `<tr>/<td>` — so the nine UI assertions that
  indexed `tbody tr:nth-child(2) td` were rewritten against `.ant-table-row` / `.ant-table-cell`
  first, in its own commit, and the two that depended on "the first rendered row is the page's
  first row" now assert on the target row instead.
- **Page-turn timing varies 2-4x with machine load**, so `parquet-wide-page-turn` asserts the
  best of three samples and reports all of them: 210-915 ms warm and 520-1,850 ms cold were all
  observed on the same build and hardware.
- **Inline bytes over the bridge** are base64 now, not a `number[]` (5-8x the file on a JSON
  message vs 4/3). `parquet-inline-buffer` renders a virtual document from a base64 payload, so
  the decode path is covered; nothing measures the message size itself.
- **JSONL open latency** (the 80 MB index scan, ~0.3 s here) is not gated; the window and
  search checks above catch the shape regressions, and the index scan is linear by design.
  Since ADR-0026 the host disk cache skips the scan on a fingerprint hit; the invariant is
  asserted with a counting ByteSource (zero source reads on a hit), not with a wall clock.
- **Whole-workbook Excel parse and the CSV record scan** were measured by
  `excel-workbook-parse-probe` and `sheet-window-first-paint` until the spreadsheet viewer was
  removed in 7.0.0 ([ADR-0029](../adr/0029-narrow-to-two-viewers.md)); their numbers live in
  ADR-0027/ADR-0028 as history.
- **JSON Preview array index** is checked by the JSON perf scenarios (<6 s on a 91.6 MB array,
  the cold path). ADR-0028 caches the top-level record ranges in the host disk store; a hit
  still reads the text but skips `indexJsonArray`. The cached path is not in the perf gate.
- **Open latency itself** (1-3 s for 1M rows x 5 columns, dominated by decoding the first data
  page per column plus loading the ~430 KB parquet bundle) is not asserted either: it moves
  with bundle size, and the byte budget above already catches the failure mode that mattered.
- Nothing here asserts smoothness of scrolling; only the numbers above and the frame scenarios
  are enforced.
