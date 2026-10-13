import { toSuiteError, type HistoryEntry, type HistoryQuery, type SuiteError } from '@suite/contracts';
import { readonly, ref, shallowRef, type Ref, type ShallowRef } from 'vue';

// History search (WP 2.3 item 7): full-text search runs in the core (history.search); this composable debounces the
// text, discards stale responses, and pages with the `before` cursor.

export type HistoryRange = 'any' | 'today' | 'week' | 'month';

export interface HistoryFilters {
  text: string;
  connectionId: string | null;
  status: HistoryEntry['status'] | null;
  /** Applied here: HistoryQuery has no date bound, so paging stops at the first entry older than the cutoff. */
  range: HistoryRange;
}

export type HistorySearchFn = (
  query: HistoryQuery,
  options: { signal: AbortSignal },
) => Promise<HistoryEntry[]>;

export interface HistorySearch {
  /** Newest first, no duplicates. */
  entries: ShallowRef<readonly HistoryEntry[]>;
  filters: Readonly<Ref<HistoryFilters>>;
  loading: Readonly<Ref<boolean>>;
  /** No more pages. */
  done: Readonly<Ref<boolean>>;
  error: Readonly<Ref<SuiteError | null>>;
  /** Text changes are debounced; other filters search at once. */
  setFilters(patch: Partial<HistoryFilters>): void;
  refresh(): Promise<void>;
  loadMore(): Promise<void>;
  remove(ids: readonly string[]): void;
  dispose(): void;
}

const DAY_MS = 86_400_000;
/** HistoryQuery.limit's ceiling (spec 02 §2.9). */
const MAX_LIMIT = 500;

function cutoff(range: HistoryRange, now: number): number | null {
  switch (range) {
    case 'any':
      return null;
    case 'today': {
      const start = new Date(now);
      start.setHours(0, 0, 0, 0);
      return start.getTime();
    }
    case 'week':
      return now - 7 * DAY_MS;
    case 'month':
      return now - 30 * DAY_MS;
  }
}

/** One millisecond after `iso`: entries at exactly `iso` are asked for again, then dropped by id. */
const justAfter = (iso: string): string => new Date(Date.parse(iso) + 1).toISOString();

export function createHistorySearch(
  search: HistorySearchFn,
  options: { pageSize?: number; debounceMs?: number; now?: () => number } = {},
): HistorySearch {
  const pageSize = options.pageSize ?? 100;
  const debounceMs = options.debounceMs ?? 100;
  const now = options.now ?? Date.now;

  const entries = shallowRef<readonly HistoryEntry[]>([]);
  const filters = ref<HistoryFilters>({ text: '', connectionId: null, status: null, range: 'any' });
  const loading = ref(false);
  const done = ref(false);
  const error = shallowRef<SuiteError | null>(null);

  let generation = 0;
  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function query(before: string | undefined, limit: number): HistoryQuery {
    const { text, connectionId, status } = filters.value;
    const trimmed = text.trim();
    return {
      ...(trimmed ? { text: trimmed } : {}),
      ...(connectionId ? { connectionId } : {}),
      ...(status ? { status } : {}),
      ...(before === undefined ? {} : { before }),
      limit,
    };
  }

  /** Fetches one page; resolves to null when a newer request superseded it. */
  async function fetchPage(before: string | undefined, limit = pageSize): Promise<HistoryEntry[] | null> {
    controller?.abort();
    const own = new AbortController();
    controller = own;
    const mine = ++generation;
    loading.value = true;
    try {
      const page = await search(query(before, limit), { signal: own.signal });
      if (mine !== generation) return null;
      error.value = null;
      return page;
    } catch (cause) {
      if (mine !== generation) return null;
      error.value = toSuiteError(cause);
      done.value = true;
      return null;
    } finally {
      if (mine === generation) {
        loading.value = false;
        controller = null;
      }
    }
  }

  /** Appends a page, keeping only unseen entries inside the date range. */
  function append(page: HistoryEntry[], base: readonly HistoryEntry[], limit = pageSize): void {
    const floor = cutoff(filters.value.range, now());
    const seen = new Set(base.map((e) => e.id));
    const fresh: HistoryEntry[] = [];
    let older = false;
    for (const e of page) {
      if (floor !== null && Date.parse(e.executedAt) < floor) {
        older = true;
        break;
      }
      if (!seen.has(e.id)) fresh.push(e);
    }
    entries.value = [...base, ...fresh];
    if (older || page.length < limit) done.value = true;
  }

  async function refresh(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    done.value = false;
    const page = await fetchPage(undefined);
    if (page) append(page, []);
  }

  async function loadMore(): Promise<void> {
    if (done.value || loading.value) return;
    const last = entries.value.at(-1);
    if (!last) return refresh();
    const base = entries.value;
    // The cursor is a timestamp and the core's bound is strict, so ask again from just after the last one, widened
    // by the entries already shown at that timestamp; they come back first and are dropped by id.
    let ties = 0;
    for (let i = base.length - 1; i >= 0 && base[i]?.executedAt === last.executedAt; i--) ties++;
    const limit = pageSize + ties;
    if (limit > MAX_LIMIT) {
      // More ties than one request can hold: step strictly past them.
      const page = await fetchPage(last.executedAt);
      if (page) append(page, base);
      return;
    }
    const page = await fetchPage(justAfter(last.executedAt), limit);
    if (page) append(page, base, limit);
  }

  function setFilters(patch: Partial<HistoryFilters>): void {
    const textOnly = Object.keys(patch).every((k) => k === 'text');
    filters.value = { ...filters.value, ...patch };
    if (timer) clearTimeout(timer);
    timer = null;
    if (textOnly && debounceMs > 0) timer = setTimeout(() => void refresh(), debounceMs);
    else void refresh();
  }

  return {
    entries,
    filters: readonly(filters),
    loading: readonly(loading),
    done: readonly(done),
    error: readonly(error),
    setFilters,
    refresh,
    loadMore,
    remove(ids) {
      const doomed = new Set(ids);
      entries.value = entries.value.filter((e) => !doomed.has(e.id));
    },
    dispose() {
      if (timer) clearTimeout(timer);
      generation++;
      controller?.abort();
    },
  };
}
