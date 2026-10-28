import type { ServerBackup, ServerChangeRequest } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed } from 'vue';

import { servers } from '../composables/context';
import { serverListing } from './listing';

// The Backups tab's listing (deploy Phase 4 plan §3.4, PR 8): the Server's backup timers and their dumps
// (deploy.backups.list, read-only), read when the tab shows and again when a job on the Server ends, since an install,
// Run now or Remove changes them. Every change goes through Review changes (stores/changes.ts).
//
// A plain Remove keeps the dumps, and the listing no longer names a backup whose timer is gone, so the dumps it left
// come from the Server's latest jobs instead (#417's handoff): each backup whose newest succeeded remove kept them, and
// that isn't listed again. Their purge is the core's since #403.

/** How many of the Server's latest jobs are read for removes that kept their dumps. */
const HISTORY_JOBS = 50;

export const useBackupsStore = defineStore('deploy.server.backups', () => {
  /** A finished job's request never changes: each is read once. */
  const requests = new Map<string, ServerChangeRequest>();

  async function requestOf(jobId: string): Promise<ServerChangeRequest> {
    const known = requests.get(jobId);
    if (known) return known;
    const { request } = (await servers().core.deploy.jobs.get({ jobId })).changeSet;
    requests.set(jobId, request);
    return request;
  }

  /** The backups whose newest succeeded remove kept their dumps; none when the history can't be read. */
  async function keptDumps(serverId: string): Promise<string[]> {
    try {
      const { jobs } = await servers().core.deploy.jobs.list({ serverId, limit: HISTORY_JOBS });
      const removes = jobs.filter(
        (job) => job.area === 'backup' && job.action === 'remove' && job.state === 'succeeded',
      );
      const newest = new Map<string, boolean>();
      for (const job of removes) {
        const request = await requestOf(job.jobId);
        if (request.area === 'backup' && request.action === 'remove' && !newest.has(request.slug))
          newest.set(request.slug, request.purge);
      }
      return [...newest].flatMap(([slug, purged]) => (purged ? [] : [slug]));
    } catch {
      return [];
    }
  }

  const { items, ...listing } = serverListing(async (serverId) => {
    const [{ backups }, kept] = await Promise.all([
      servers().core.deploy.backups.list({ serverId }),
      keptDumps(serverId),
    ]);
    return { backups, kept: kept.filter((slug) => !backups.some((backup) => backup.slug === slug)) };
  });
  /** null until the first read answers. */
  const backups = computed<ServerBackup[] | null>(() => items.value?.backups ?? null);
  /** The backups removed without their dumps: their folders are still on the Server. */
  const kept = computed<string[]>(() => items.value?.kept ?? []);
  return { ...listing, backups, kept };
});
