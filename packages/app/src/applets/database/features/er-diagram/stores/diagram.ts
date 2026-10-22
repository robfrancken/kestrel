import { defineStore } from 'pinia';

import type { DiagramSession } from '../composables/session';

// The live sessions of the open ER diagram tabs, by tab id (WP 5.8 plan §2.6): the tab creates its session, the
// commands act on the active tab's, and closing the tab disposes of it.

export const useErDiagramStore = defineStore('erDiagram', () => {
  const sessions = new Map<string, DiagramSession>();
  return {
    get: (tabId: string): DiagramSession | null => sessions.get(tabId) ?? null,
    ensure(tabId: string, create: () => DiagramSession): DiagramSession {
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
