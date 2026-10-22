import { defineStore } from 'pinia';

import type { DiffSession } from '../composables/session';

// The live sessions of the open Schema diff tabs, by tab id (WP 5.12 §2.7): the tab creates its session, the commands
// act on the active tab's, and closing the tab disposes of it.

export const useSchemaDiffStore = defineStore('schemaDiff', () => {
  const sessions = new Map<string, DiffSession>();
  return {
    get: (tabId: string): DiffSession | null => sessions.get(tabId) ?? null,
    ensure(tabId: string, create: () => DiffSession): DiffSession {
      let session = sessions.get(tabId);
      if (!session) {
        session = create();
        sessions.set(tabId, session);
      }
      return session;
    },
    dispose(tabId: string): void {
      sessions.get(tabId)?.dispose();
      sessions.delete(tabId);
    },
  };
});
