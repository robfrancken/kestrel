import type { SiteParity } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import { manager, tryCore } from '../composables/context';

// Parity with the server (local sites Phase 3 plan §3.5, workflow 12): the comparison the view shows. Opening it reads
// nothing; Compare, the user's press, opens the SSH session (servers.open may ask about a host key or for a password),
// and a new environment drops the last answer rather than read again by itself.

export interface ParityQuery {
  projectId: string;
  environmentKey: string;
  siteId?: string;
}

export const useParityStore = defineStore('sites.manager.parity', () => {
  const query = shallowRef<ParityQuery | null>(null);
  const result = shallowRef<SiteParity | null>(null);
  const comparing = shallowRef(false);

  function open(next: ParityQuery): void {
    query.value = next;
    result.value = null;
  }

  function setEnvironment(environmentKey: string): void {
    if (query.value === null) return;
    query.value = { ...query.value, environmentKey };
    result.value = null;
  }

  async function compare(): Promise<void> {
    const asked = query.value;
    if (asked === null || comparing.value) return;
    comparing.value = true;
    try {
      const found = await tryCore('sites.parity.error', () => manager().core.sites.parity({ ...asked }));
      if (found !== undefined && query.value === asked) result.value = found;
    } finally {
      comparing.value = false;
    }
  }

  const close = (): void => {
    query.value = null;
    result.value = null;
  };

  return { query, result, comparing, open, setEnvironment, compare, close };
});
