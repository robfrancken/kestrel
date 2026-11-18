import { toSuiteError, type SuiteError } from '@suite/contracts';
import { defineStore } from 'pinia';

import { servers } from '../composables/context';
import { serverListing } from './listing';

// The Heartbeats tab's listing (deploy Phase 4 plan §3.5, PR 9): each heartbeat by its host, whether the core holds
// its URL, and when it pings (deploy.heartbeats.list), read as the Backups tab's is. A URL goes to the core once,
// through setUrl, which answers nothing: this store never keeps one. The timers are change sets (stores/changes.ts).

export const useHeartbeatsStore = defineStore('deploy.server.heartbeats', () => {
  const { items: heartbeats, ...listing } = serverListing(
    async (serverId) => (await servers().core.deploy.heartbeats.list({ serverId })).heartbeats,
  );

  /** Sends a heartbeat's URL to the core; answers why it was refused, or null. */
  async function setUrl(params: {
    serverId: string;
    slug: string;
    secret: string;
    onMyNetwork: boolean;
  }): Promise<SuiteError | null> {
    try {
      await servers().core.deploy.heartbeats.setUrl(params);
    } catch (caught) {
      return toSuiteError(caught);
    }
    void listing.load(params.serverId);
    return null;
  }

  return { ...listing, heartbeats, setUrl };
});
