import type { CodeRunRecord, CodeRunSummary, CodeScratchpadRef } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowReactive, shallowRef } from 'vue';

import { workbench } from '../composables/context';
import { refKey } from './scratchpads';

// Query-lens design §6.1: each scratchpad's run history, as the core keeps it (code.history.*): its newest runs first,
// a page at a time, refreshed when the History panel opens and when a run of the scratchpad finishes. A stored run never
// changes, so the last RECORDS_KEPT opened are kept for the window, until Delete or Clear history takes them away.

const PAGE = 20;
const RECORDS_KEPT = 200;

/** One scratchpad's list as far as it has been read. */
export interface HistoryPage {
  runs: readonly CodeRunSummary[];
  /** The `before` of the next page; null when there's no more. */
  next: string | null;
  loading: boolean;
}

const EMPTY: HistoryPage = Object.freeze({ runs: [], next: null, loading: false });

export const useHistoryStore = defineStore('code.history', () => {
  const pages = shallowReactive(new Map<string, HistoryPage>());
  /** Opened runs, the most recently opened last. */
  const records = new Map<string, Promise<CodeRunRecord>>();
  /** Bumped when runs are deleted, so views showing a stored run check that it's still there. */
  const removals = shallowRef(0);

  const page = (ref: CodeScratchpadRef): HistoryPage => pages.get(refKey(ref)) ?? EMPTY;

  async function load(ref: CodeScratchpadRef, before?: string): Promise<void> {
    const key = refKey(ref);
    const shown = pages.get(key) ?? EMPTY;
    pages.set(key, { ...shown, loading: true });
    try {
      const { runs, next } = await workbench().core.code.history.list({
        scratchpad: ref,
        limit: PAGE,
        ...(before === undefined ? {} : { before }),
      });
      const kept = before === undefined ? [] : (pages.get(key)?.runs ?? []);
      pages.set(key, { runs: [...kept, ...runs], next, loading: false });
    } catch (error) {
      pages.set(key, { ...(pages.get(key) ?? EMPTY), loading: false });
      throw error;
    }
  }

  /** The first page again. */
  const refresh = (ref: CodeScratchpadRef): Promise<void> => load(ref);

  /** The next page, after what's listed. */
  async function more(ref: CodeScratchpadRef): Promise<void> {
    const { next, loading } = page(ref);
    if (next !== null && !loading) await load(ref, next);
  }

  /** A stored run with its code and events. */
  function get(runId: string): Promise<CodeRunRecord> {
    let found = records.get(runId);
    if (found) records.delete(runId);
    else {
      found = workbench().core.code.history.get({ runId });
      // A failure isn't kept: the next ask tries again.
      found.catch(() => records.delete(runId));
    }
    records.set(runId, found);
    for (const oldest of records.keys()) {
      if (records.size <= RECORDS_KEPT) break;
      records.delete(oldest);
    }
    return found;
  }

  async function remove(ref: CodeScratchpadRef, runId: string): Promise<void> {
    await workbench().core.code.history.remove({ runId });
    records.delete(runId);
    const key = refKey(ref);
    const shown = pages.get(key);
    if (shown) pages.set(key, { ...shown, runs: shown.runs.filter((run) => run.runId !== runId) });
    removals.value++;
  }

  /**
   * Clears a scratchpad's history. A stored run doesn't say which scratchpad it came from, so every opened run is let
   * go: one of them may be this scratchpad's without being on a page read so far, and the others are fetched again.
   */
  async function clear(ref: CodeScratchpadRef): Promise<void> {
    await workbench().core.code.history.clear({ scratchpad: ref });
    records.clear();
    pages.set(refKey(ref), EMPTY);
    removals.value++;
  }

  return { page, removals, refresh, more, get, remove, clear };
});
