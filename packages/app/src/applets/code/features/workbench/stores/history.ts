import type { CodeRunRecord, CodeRunSummary, CodeScratchpadRef } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowReactive } from 'vue';

import { workbench } from '../composables/context';
import { refKey } from './scratchpads';

// Query-lens design §6.1: each scratchpad's run history, as the core keeps it (code.history.*): its newest runs first,
// a page at a time, refreshed when the History panel opens and when a run of the scratchpad finishes. Stored runs are
// fetched once and kept for the window: a stored run never changes.

const PAGE = 20;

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
  const records = new Map<string, Promise<CodeRunRecord>>();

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
    if (!found) {
      found = workbench().core.code.history.get({ runId });
      records.set(runId, found);
      // A failure isn't kept: the next ask tries again.
      found.catch(() => records.delete(runId));
    }
    return found;
  }

  async function remove(ref: CodeScratchpadRef, runId: string): Promise<void> {
    await workbench().core.code.history.remove({ runId });
    records.delete(runId);
    const key = refKey(ref);
    const shown = pages.get(key);
    if (shown) pages.set(key, { ...shown, runs: shown.runs.filter((run) => run.runId !== runId) });
  }

  async function clear(ref: CodeScratchpadRef): Promise<void> {
    await workbench().core.code.history.clear({ scratchpad: ref });
    for (const run of page(ref).runs) records.delete(run.runId);
    pages.set(refKey(ref), EMPTY);
  }

  return { page, refresh, more, get, remove, clear };
});
