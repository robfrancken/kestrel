import type { RpcMessage } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { duplicateIds, renderBefore } from '#app/shell/__tests__/harness';
import ServerActivityTab from '../components/ServerActivityTab.vue';
import { disposeActivityTabs } from '../stores/activity';
import { ACTIVITY_TAB_TYPE } from '../feature';
import { CONNECTION_IDS, mountActivity, openActivity, settle, until, type ActivityApp } from './helpers';

// The feature's commands (WP 5.10 plan §2.9): one Server activity tab per connection, offered only when the driver
// lists sessions, and its refresh bound only on that tab.

let app: ActivityApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeActivityTabs();
  vi.restoreAllMocks();
});

const activityTabs = (a: ActivityApp) =>
  a.shell.workspace.current().tabs.filter((tab) => tab.type === ACTIVITY_TAB_TYPE);

describe('server activity commands', () => {
  it('opens one tab per connection, and focuses it again', async () => {
    app = await mountActivity();
    await openActivity(app);
    await app.shell.commands.execute('query.newTab');
    await app.shell.commands.execute('serverActivity.open');
    expect(activityTabs(app)).toHaveLength(1);
    expect(app.shell.tabs.active()?.type).toBe(ACTIVITY_TAB_TYPE);
  });

  it('counts sessions by state as stat tiles (UI-27, board NebActivity)', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await until(() => (tab.sessions.value?.items.length ?? 0) > 0);
    await settle();
    const items = tab.sessions.value?.items ?? [];
    const value = (id: string): string =>
      document
        .querySelector(`[data-testid="serverActivity.stat.${id}"] [data-slot="stat-tile-value"]`)
        ?.textContent?.trim() ?? '';
    expect(value('active')).toBe(String(items.filter((p) => p.state === 'active').length));
    expect(value('waiting')).toBe(String(items.filter((p) => p.state === 'waiting').length));
    expect(value('idleInTransaction')).toBe(
      String(items.filter((p) => p.state === 'idleInTransaction').length),
    );
  });

  it('is offered only for a driver that lists sessions', async () => {
    app = await mountActivity();
    expect(app.shell.commands.enabled('serverActivity.open')).toBe(true);
    app.unmount();
    app = await mountActivity(CONNECTION_IDS.localSqlite);
    expect(app.shell.commands.enabled('serverActivity.open')).toBe(false);
  });

  it('binds refresh only while the activity tab is on screen', async () => {
    app = await mountActivity();
    expect(app.shell.commands.enabled('serverActivity.refresh')).toBe(false);
    await openActivity(app);
    expect(app.shell.commands.enabled('serverActivity.refresh')).toBe(true);
  });

  it(
    'auto-refresh on a slow server never has two list requests in flight (ACT-3)',
    { timeout: 30_000 },
    async () => {
      app = await mountActivity(CONNECTION_IDS.prodEu, { scenario: 'slow' });
      const tab = await openActivity(app);
      // Every activity.list request until its response: the most at once must be one.
      const transport = app.transport();
      const open = new Set<number>();
      const seen = { most: 0, total: 0 };
      const send = transport.send.bind(transport);
      transport.send = (message: RpcMessage) => {
        if (message.t === 'req' && message.method === 'activity.list') {
          open.add(message.id);
          seen.total++;
          seen.most = Math.max(seen.most, open.size);
        }
        send(message);
      };
      const off = transport.onMessage((message) => {
        const reply = message as RpcMessage;
        if (reply.t === 'res') open.delete(reply.id);
      });
      tab.update({ refreshSeconds: 2 });
      await settle(9000);
      off();
      expect(seen.total).toBeGreaterThan(1);
      expect(seen.most).toBe(1);
    },
  );
});

// WP 5.14 (plan §2.4): two activity tabs on screen at once, as split panes show them.
describe('two activity tabs on screen', () => {
  it('share no element id, in the sessions and the locks views', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    const off = renderBefore(app, ServerActivityTab, { tab: app.shell.tabs.active() });
    await settle(50);
    expect(duplicateIds()).toEqual([]);
    tab.update({ view: 'locks' });
    await settle(200);
    expect(document.querySelectorAll('[data-testid="serverActivity.tab"]')).toHaveLength(2);
    expect(duplicateIds()).toEqual([]);
    off();
  });
});
