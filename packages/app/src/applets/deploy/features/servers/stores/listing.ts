import { toSuiteError, type SuiteError } from '@suite/contracts';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { isFinalJob } from '../composables/view';

// A Server's read-only listing on its page (deploy Phase 4 plan §3.4, §3.5): its backups, or its heartbeats. It is read
// when its tab shows, and again when a job on the Server ends, since an install, a run or a remove changes it. Every
// change goes through Review changes (stores/changes.ts).

export function serverListing<T>(read: (serverId: string) => Promise<T>) {
  const serverId = shallowRef<string | null>(null);
  /** null until the first read answers. */
  const items = shallowRef<T | null>(null);
  /** Why the last read failed; the tab words it. */
  const error = shallowRef<SuiteError | null>(null);

  const shows = (id: string): boolean => serverId.value === id;

  async function load(id: string): Promise<void> {
    if (!shows(id)) [serverId.value, items.value, error.value] = [id, null, null];
    try {
      const found = await read(id);
      if (shows(id)) [items.value, error.value] = [found, null];
    } catch (caught) {
      if (shows(id)) error.value = toSuiteError(caught);
    }
  }

  function hide(): void {
    [serverId.value, items.value, error.value] = [null, null, null];
  }

  function listen(ctx: FeatureContext): () => void {
    const off = ctx.core.on('deploy.job.changed', ({ job }) => {
      if (shows(job.serverId) && isFinalJob(job.state)) void load(job.serverId);
    });
    return () => {
      off();
      hide();
    };
  }

  return { serverId, items, error, load, hide, listen };
}
