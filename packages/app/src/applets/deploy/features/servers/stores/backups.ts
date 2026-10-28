import { toSuiteError, type ServerBackup, type SuiteError } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { servers } from '../composables/context';
import { isFinalJob } from '../composables/view';

// The Backups tab's listing (deploy Phase 4 plan §3.4, PR 8): the Server's backup timers and their dumps
// (deploy.backups.list, read-only), read when the tab shows and again when a job on the Server ends, since an install,
// Run now or Remove changes them. Every change goes through Review changes (stores/changes.ts).

export const useBackupsStore = defineStore('deploy.server.backups', () => {
  const serverId = shallowRef<string | null>(null);
  /** null until the first read answers. */
  const backups = shallowRef<ServerBackup[] | null>(null);
  /** Why the last read failed; the tab words it. */
  const error = shallowRef<SuiteError | null>(null);

  const shows = (id: string): boolean => serverId.value === id;

  async function load(id: string): Promise<void> {
    if (!shows(id)) [serverId.value, backups.value, error.value] = [id, null, null];
    try {
      const read = await servers().core.deploy.backups.list({ serverId: id });
      if (shows(id)) [backups.value, error.value] = [read.backups, null];
    } catch (caught) {
      if (shows(id)) error.value = toSuiteError(caught);
    }
  }

  function hide(): void {
    [serverId.value, backups.value, error.value] = [null, null, null];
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

  return { serverId, backups, error, load, hide, listen };
});
