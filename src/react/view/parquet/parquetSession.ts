/**
 * Parquet paging session: everything about "which rows are on screen and which bytes have
 * already been read" — with no React, no DOM and no hyparquet import, so it can be exercised
 * by `node --test` with a fake reader.
 *
 * The invariants this module owns (each one used to live in a comment inside the component,
 * where several call sites had to remember it separately):
 *
 *  1. Only the newest `showPage()` may land. A slower earlier load resolves as `stale`.
 *  2. A prefetch that started before `reset()` must never populate the new cache. The old
 *     component checked the sequence guard on the visible page but not on the prefetch, so a
 *     reload could serve the previous file's rows from the new file's cache.
 *  3. Reads are cached in **chunks**, not pages, and the cache is bounded. Decoding a parquet
 *     data page costs the same whether one row is asked for or twenty thousand — measured on a
 *     202 MB / 1.1 M row file: 50 rows and 20,000 rows both read 22.6 MB and took ~1.4 s. With a
 *     page-sized read every turn paid that cost; with a chunk it is paid once per chunk and the
 *     turns inside it cost nothing.
 *  4. Page <-> row arithmetic lives here: `rowToPage`, `pageToRow`, `endOf`, `totalPages` and
 *     `clampPage`. Nothing else may do `page * pageSize`, `row / pageSize` or
 *     `Math.ceil(rowCount / pageSize)` again. A view that must re-render on a change keeps
 *     `session.paging` (one immutable snapshot) in state; it never recomputes from its own copy.
 *
 * The viewer is read-only: there is no edit map, no patch and no save payload. Rows go straight
 * from the source to the table.
 */

export type ParquetRow = Record<string, unknown>;

export interface ParquetRowsSource {
  rowCount: number;
  readRows(start: number, end: number): Promise<ParquetRow[]>;
}

export interface ParquetSessionOptions {
  pageSize?: number;
  /** Rows read in one go. Deliberately much larger than a page; see invariant 3. */
  chunkSize?: number;
  /** Chunks kept in memory; the viewer prefetches the next one. */
  maxCachedChunks?: number;
  /**
   * Optional cost gate for speculative prefetching. Explicit showPage() reads ignore it.
   * Heavy row groups make the next 5,000-row chunk gigabytes to decode; the caller can decline it.
   */
  shouldPrefetchChunk?: (start: number, end: number) => boolean;
}

/**
 * The paging numbers a view needs in order to render: the page size and how many pages that
 * makes. Immutable, and the same object until the page size changes, so a view can hold it in
 * one `useState` and `setState(session.paging)` after every measurement without an extra render.
 */
export interface PagingSnapshot {
  readonly pageSize: number;
  readonly totalPages: number;
}

export interface PageSnapshot {
  page: number;
  /** First row of this page, 0-based. */
  start: number;
  /** Exclusive end row. */
  end: number;
  rows: ParquetRow[];
  /** True when a newer showPage() superseded this one; the caller must ignore it. */
  stale: boolean;
}

const DEFAULT_PAGE_SIZE = 50;
const DEFAULT_CHUNK_SIZE = 5_000;
const DEFAULT_MAX_CACHED_CHUNKS = 3;

export class ParquetSession {
  readonly chunkSize: number;
  readonly rowCount: number;

  private readonly source: ParquetRowsSource;
  private readonly maxCachedChunks: number;
  private readonly shouldPrefetchChunk: ((start: number, end: number) => boolean) | undefined;
  private readonly cache = new Map<number, ParquetRow[]>();
  private readonly pending = new Map<number, Promise<ParquetRow[]>>();

  private pageSizeValue: number;
  private pagingValue: PagingSnapshot;

  /** Bumped by reset(); in-flight work from an older generation is discarded. */
  private generation = 0;
  /** Bumped by showPage(); only the newest load may become `rows`. */
  private loadSeq = 0;

  private currentPage = 0;
  private currentRows: ParquetRow[] = [];

  /** Row to restore when the page size is known; cleared once restored. */
  private restoreRow = 0;
  /** True while waiting for the restore to land; prevents persisting page 0 over the stored row. */
  private restorePending = false;

  constructor(source: ParquetRowsSource, options: ParquetSessionOptions = {}) {
    this.source = source;
    this.pageSizeValue = Math.max(1, options.pageSize ?? DEFAULT_PAGE_SIZE);
    this.chunkSize = Math.max(this.pageSizeValue, options.chunkSize ?? DEFAULT_CHUNK_SIZE);
    this.rowCount = Math.max(0, source.rowCount);
    this.maxCachedChunks = Math.max(1, options.maxCachedChunks ?? DEFAULT_MAX_CACHED_CHUNKS);
    this.shouldPrefetchChunk = options.shouldPrefetchChunk;
    this.pagingValue = this.buildPaging();
  }

  /** Rows per page. The viewer keeps this equal to the rows its viewport shows. */
  get pageSize(): number {
    return this.pageSizeValue;
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.rowCount / this.pageSizeValue));
  }

  /**
   * `pageSize` and `totalPages` as one immutable value, for a view that has to re-render when
   * they change. The identity only changes with the page size (the row count is fixed for the
   * life of a session), so storing it in React state is a no-op while nothing changed.
   */
  get paging(): PagingSnapshot {
    return this.pagingValue;
  }

  private buildPaging(): PagingSnapshot {
    return Object.freeze({ pageSize: this.pageSize, totalPages: this.totalPages });
  }

  /**
   * Change the page size without losing the decoded chunks.
   *
   * A page is "one screenful", so it changes with the window. The cache is keyed by chunk, which
   * does not depend on the page size, so re-paging a big file must not cost another read.
   *
   * If `keepRow` is provided, returns the page holding that row; otherwise, if a restore is
   * pending, returns the page holding the restore row and clears the restore. If neither,
   * returns the page holding the current first visible row (so a resize does not move the reader).
   */
  setPageSize(size: number, keepRow?: number): number {
    const next = this.normalizePageSize(size);
    // The row on screen is read with the *old* size: `startOf` multiplies by `pageSize`, so
    // assigning the new size first would turn page 2 of 50 into "row 40" of a 20-row grid.
    const row =
      keepRow !== undefined
        ? keepRow
        : this.restorePending
          ? this.restoreRow
          : this.startOf(this.currentPage);
    if (next !== this.pageSizeValue) {
      this.pageSizeValue = next;
      this.pagingValue = this.buildPaging();
    }
    if (this.restorePending && keepRow === undefined) {
      this.restorePending = false;
    }
    return this.clampPage(this.pageOf(Math.max(0, row)));
  }

  /**
   * Apply a measured screenful. Returns the page to show, or `null` when there is nothing to do.
   *
   * Two things make this more than `size !== pageSize`: a restore that is still pending must be
   * turned into a page by the first measurement even when the size happens to match (a new
   * document opened in a viewer that already knows its size, or a body that measures exactly the
   * minimum), and the comparison has to be against the session's own size, not against a copy of
   * it held by the view, which can already be up to date while this session is not.
   */
  fitPageSize(size: number): number | null {
    if (!this.restorePending && this.normalizePageSize(size) === this.pageSizeValue) return null;
    return this.setPageSize(size);
  }

  private normalizePageSize(size: number): number {
    return Math.max(1, Math.min(this.chunkSize, Math.floor(size)));
  }

  get page(): number {
    return this.currentPage;
  }

  /** Rows of the current page. */
  get rows(): ParquetRow[] {
    return this.currentRows;
  }

  startOf(page: number): number {
    return page * this.pageSize;
  }

  pageOf(row: number): number {
    return Math.floor(row / this.pageSize);
  }

  /** Exclusive end row of `page`: the page size past its start, cut short by the last page. */
  endOf(page: number): number {
    return Math.min(this.rowCount, this.startOf(page) + this.pageSize);
  }

  /** Alias for `pageOf`: clearer when computing which page holds a row. */
  rowToPage(row: number): number {
    return this.pageOf(row);
  }

  /** Alias for `startOf`: clearer when computing the first row of a page. */
  pageToRow(page: number): number {
    return this.startOf(page);
  }

  /** Mark a row to restore once the page size is known; typically called before the first render. */
  restoreToRow(row: number): void {
    this.restoreRow = Math.max(0, row);
    this.restorePending = true;
  }

  /** Clear the restore target without restoring; used when the user navigates elsewhere. */
  clearRestore(): void {
    this.restoreRow = 0;
    this.restorePending = false;
  }

  /** True while a restore is pending; the persister should not overwrite the stored row with page 0. */
  get isRestorePending(): boolean {
    return this.restorePending;
  }

  clampPage(page: number): number {
    return Math.max(0, Math.min(this.totalPages - 1, page));
  }

  /** Load a page and make it current. Resolves `stale: true` when superseded. */
  async showPage(page: number): Promise<PageSnapshot> {
    const target = this.clampPage(page);
    const start = this.startOf(target);
    const end = this.endOf(target);
    const seq = ++this.loadSeq;
    const generation = this.generation;
    // A load sliced with one page size must not land after another page size took over: the
    // rows would be right but the page-local cursor row would point at a different row.
    const pageSize = this.pageSizeValue;

    const rows = await this.loadRows(start, end);
    if (generation !== this.generation || seq !== this.loadSeq || pageSize !== this.pageSizeValue) {
      return { page: target, start, end, rows: [], stale: true };
    }

    this.currentPage = target;
    this.currentRows = rows;
    // If we just loaded the page holding the restore row, mark the restore as complete.
    if (this.restorePending && start === this.restoreRow) {
      this.restorePending = false;
    }
    return { page: target, start, end, rows, stale: false };
  }

  /**
   * Warm the cache for `page` without waiting. Failures are swallowed: a prefetch is an
   * optimisation, never a correctness requirement.
   *
   * Reads the page's chunk, and — once that chunk is in memory — the one after it. Crossing a
   * chunk boundary costs a full read, so leaving it to the turn that hits it would make one page
   * turn in every hundred slow for no reason.
   */
  prefetch(page: number): void {
    if (page < 0 || page >= this.totalPages) return;
    const chunk = this.chunkOf(this.startOf(this.clampPage(page)));
    if (!this.cache.has(chunk)) {
      this.warmChunk(chunk);
      return;
    }
    this.warmChunk(chunk + 1);
  }

  /** Drop every cached chunk and pending load. In-flight work becomes stale. */
  reset(): void {
    this.generation++;
    this.loadSeq++;
    this.cache.clear();
    this.pending.clear();
    this.currentPage = 0;
    this.currentRows = [];
  }

  private chunkOf(row: number): number {
    return Math.floor(row / this.chunkSize);
  }

  /** Rows `[start, end)` from whichever chunk holds them. */
  private async loadRows(start: number, end: number): Promise<ParquetRow[]> {
    const chunk = this.chunkOf(start);
    const chunkStart = chunk * this.chunkSize;
    const rows = await this.loadChunk(chunk);
    return rows.slice(start - chunkStart, end - chunkStart);
  }

  private loadChunk(chunk: number): Promise<ParquetRow[]> {
    if (chunk * this.chunkSize >= this.rowCount) return Promise.resolve([]);
    const cached = this.cache.get(chunk);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.pending.get(chunk);
    if (inFlight) return inFlight;

    const start = chunk * this.chunkSize;
    const end = Math.min(this.rowCount, start + this.chunkSize);
    const generation = this.generation;
    const load = this.source
      .readRows(start, end)
      .then((rows) => {
        // A reset() while this was in flight must not repopulate the new cache.
        if (generation === this.generation) this.remember(chunk, rows);
        return rows;
      })
      .finally(() => {
        if (this.pending.get(chunk) === load) this.pending.delete(chunk);
      });

    this.pending.set(chunk, load);
    return load;
  }

  private warmChunk(chunk: number): void {
    const start = chunk * this.chunkSize;
    const end = Math.min(this.rowCount, start + this.chunkSize);
    if (start >= this.rowCount) return;
    if (this.shouldPrefetchChunk && !this.shouldPrefetchChunk(start, end)) return;
    if (this.cache.has(chunk) || this.pending.has(chunk)) return;
    void this.loadChunk(chunk).catch(() => undefined);
  }

  private remember(chunk: number, rows: ParquetRow[]): void {
    if (rows.length === 0) return;
    this.cache.set(chunk, rows);
    while (this.cache.size > this.maxCachedChunks) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }
}
