import { computed, type ComputedRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { LensMark } from '../components/PhpEditor';
import { analyse, gutterMarks, summaryParts, type Lens } from '#app/shared/lens';
import type { RunRecord } from '../stores/runs';
import { formatMs } from './format';

// The query lens of a run, as the views show it (query-lens design §3.1, §3.3): computed in the renderer from the
// run's own events, at the slow threshold Settings has now, so changing it re-badges open runs without running them.

type Translate = (key: string, params?: Record<string, unknown>, plural?: number) => string;

/** `code.lens.slowQueryMs`, as it is now; the store is read only once a lens is wanted. */
export function useSlowMs(): ComputedRef<number> {
  return computed(() => useSettingsStore().settings['code.lens.slowQueryMs']);
}

/**
 * The run's lens. Reading `output` makes a computed re-run as events arrive (the events array itself isn't reactive);
 * analyse() memoises per events array, so every view of one run shares one analysis.
 */
export function runLens(record: RunRecord, slowMs: number): Lens {
  return record.output && analyse(record.events, { slowMs });
}

function partText({ key, params }: ReturnType<typeof summaryParts>[number], t: Translate): string {
  if ('ms' in params) return t(key, { ...params, ms: formatMs(Number(params['ms'])) });
  // '1000+' reads in the plural.
  return t(key, params, typeof params['n'] === 'number' ? params['n'] : 2);
}

/** `4 queries · 2 duplicates (N+1 on posts) · 2 ms`, from the lens's summary parts. */
export function summaryText(lens: Lens, t: Translate): string {
  return summaryParts(lens)
    .map((part) => partText(part, t))
    .join(` ${t('code.status.separator')} `);
}

/** `4 queries`: the summary's first part alone, for the status line (board "ComRun"); the rest is the Queries tab's. */
export function countText(lens: Lens, t: Translate): string {
  const [count] = summaryParts(lens);
  return count ? partText(count, t) : '';
}

/** One line of SQL, cut for a tooltip. */
function oneLine(sql: string): string {
  const flat = sql.replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat;
}

/** The editor gutter's marks for a run: per scratchpad line, its queries' SQL and time as the hover text. */
export function lensMarksOf(record: RunRecord, slowMs: number): LensMark[] {
  const lens = runLens(record, slowMs);
  return [...gutterMarks(lens)].map(([line, mark]) => ({
    line,
    count: mark.count,
    warn: mark.warn,
    title: mark.queries
      .flatMap((index) => {
        const query = lens.queries[index]?.event;
        return query ? [`${oneLine(query.sql)} · ${formatMs(query.timeMs)}`] : [];
      })
      .join('\n'),
  }));
}
