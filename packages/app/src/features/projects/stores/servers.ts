import type { Server } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { CoreClient } from '../../../shell/types';

// Saved Servers (suite integration §3.5, §5.4), kept current by `servers.changed` from any window.

export const useServersStore = defineStore('projects.servers', () => {
  const servers = shallowRef<Server[]>([]);

  async function refresh(core: CoreClient): Promise<void> {
    servers.value = await core.servers.list();
  }

  /** Refreshes on every `servers.changed`; returns the function that stops. */
  function listen(core: CoreClient): () => void {
    return core.on('servers.changed', () => void refresh(core).catch(() => undefined));
  }

  return { servers, refresh, listen };
});
