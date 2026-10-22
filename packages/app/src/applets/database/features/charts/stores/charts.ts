import { defineStore } from 'pinia';

import type { FeatureContext, ResultViewHost } from '#app/shell/types';
import { createChartSession, type ChartSession } from '../composables/session';

// The query tabs' chart sessions, by tab id (WP 5.15 plan §2.4): the Chart sub-tab makes its tab's, and keeps it while
// the sub-tab is hidden; the commands act on the active tab's; the host disposes of it when the sub-tab or the tab
// closes.

export const useChartsStore = defineStore('charts', () => {
  const sessions = new Map<string, ChartSession>();
  const dispose = (tabId: string): void => {
    sessions.get(tabId)?.dispose();
    sessions.delete(tabId);
  };
  return {
    get: (tabId: string | null | undefined): ChartSession | null => (tabId ? (sessions.get(tabId) ?? null) : null),
    ensure(host: ResultViewHost, ctx: Pick<FeatureContext, 'core' | 'toasts' | 'i18n'>): ChartSession {
      const found = sessions.get(host.tabId);
      if (found) return found;
      const session = createChartSession(ctx, host);
      sessions.set(host.tabId, session);
      host.onDispose(() => dispose(host.tabId));
      return session;
    },
    dispose,
  };
});
