import { defineStore } from 'pinia';

import { servers } from '../composables/context';
import { serverListing } from './listing';

// The Backups tab's listing (deploy Phase 4 plan §3.4, PR 8): the Server's backup timers and their dumps
// (deploy.backups.list, read-only), read when the tab shows and again when a job on the Server ends, since an install,
// Run now or Remove changes them. Every change goes through Review changes (stores/changes.ts).

export const useBackupsStore = defineStore('deploy.server.backups', () => {
  const { items: backups, ...listing } = serverListing(
    async (serverId) => (await servers().core.deploy.backups.list({ serverId })).backups,
  );
  return { ...listing, backups };
});
