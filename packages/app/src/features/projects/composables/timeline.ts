import type { TimelineEvent, TimelineFilter } from '@suite/contracts';
import { onScopeDispose, shallowRef, watch, type Ref } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { attempt } from './actions';

// The Timeline tab's data (suite principles §6): a Project's entries newest first, a page at a time by cursor, new
// entries as `timeline.appended` reports them, and Export… through the core (the renderer can't write files).

export const TIMELINE_PAGE = 50;

const matches = (event: TimelineEvent, filter: TimelineFilter): boolean =>
  (filter.environmentKey === undefined || event.environmentKey === filter.environmentKey) &&
  (filter.applet === undefined || event.applet === filter.applet) &&
  (filter.actor === undefined || event.actor.kind === filter.actor) &&
  (filter.kind === undefined || event.kind === filter.kind);

/** Loads the Project's timeline for the filter, again whenever either changes. */
export function useTimeline(ctx: FeatureContext, projectId: Ref<string>, filter: Ref<TimelineFilter>) {
  const events = shallowRef<TimelineEvent[]>([]);
  const nextCursor = shallowRef<string | null>(null);
  const loading = shallowRef(false);
  /** The last page couldn't be read: the tab says so, with Retry, instead of "nothing has happened". */
  const failed = shallowRef(false);
  let generation = 0;

  async function page(cursor: string | null): Promise<void> {
    const mine = generation;
    loading.value = true;
    try {
      const found = await attempt(ctx, 'projects.timeline.loadFailed', () =>
        ctx.core.timeline.list({
          projectId: projectId.value,
          filter: { ...filter.value },
          cursor,
          limit: TIMELINE_PAGE,
        }),
      );
      // A newer load (another Project or filter) owns the list now.
      if (mine !== generation) return;
      failed.value = found === undefined;
      if (found === undefined) return;
      const known = new Set(events.value.map((e) => e.id));
      events.value = [...events.value, ...found.events.filter((e) => !known.has(e.id))];
      nextCursor.value = found.nextCursor;
    } finally {
      if (mine === generation) loading.value = false;
    }
  }

  function reload(): void {
    generation++;
    events.value = [];
    nextCursor.value = null;
    void page(null);
  }

  watch([projectId, filter], reload, { immediate: true, deep: true });
  const off = ctx.core.on('timeline.appended', ({ event }) => {
    if (event.projectId !== projectId.value || !matches(event, filter.value)) return;
    if (!events.value.some((e) => e.id === event.id)) events.value = [event, ...events.value];
  });
  onScopeDispose(off);

  return {
    events,
    nextCursor,
    loading,
    failed,
    reload,
    more: () => (nextCursor.value === null ? Promise.resolve() : page(nextCursor.value)),
  };
}

/** Export…: Markdown or JSON, as the chosen file's extension says, with the filter the tab shows. */
export async function exportTimeline(
  ctx: FeatureContext,
  project: { id: string; name: string },
  filter: TimelineFilter,
): Promise<void> {
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const filePath = await ctx.platform.saveFile({
    title: t('projects.timeline.exportTitle'),
    defaultPath: `${project.name}-timeline.md`,
    filters: [
      { name: t('projects.timeline.markdown'), extensions: ['md'] },
      { name: 'JSON', extensions: ['json'] },
    ],
    // The core writes only the path picked here (ROB-99).
    grant: true,
  });
  if (filePath === null) return;
  const format = /\.json$/i.test(filePath) ? 'json' : 'markdown';
  const result = await attempt(ctx, 'projects.timeline.exportFailed', () =>
    ctx.core.timeline.export({ projectId: project.id, format, filePath, filter: { ...filter } }),
  );
  if (result)
    ctx.toasts.show({ kind: 'success', title: t('projects.timeline.exported', { count: result.count }) });
}
