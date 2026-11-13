import { CONNECTION_IDS, PROJECT_IDS } from '@suite/mock-core/testing';
import type { RpcMessage } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import type { FeatureEntry } from '#app/shell/registry';
import { defineFeature } from '#app/shell/types';
import feature from '../feature';
import catalog from '../locales/en.json';
import { inert, reasonOf } from '#app/shell/__tests__/tooltip';

// database.openSqlReview (deploy Phase 2 plan §3.8, PR 6, DEPLOY-16, workflow 8): the deploy applet hands over a
// plan's migration SQL with the classifier's flags. A read-only tab shows it under "This SQL runs on deploy, not
// here", in the environment's connection: no run control, and Open as a query opens an unsaved query tab that runs
// nothing. It is not a link (Q11), so it only ever comes from the app itself.

vi.setConfig({ testTimeout: 60_000 });

const SQL = 'create table orders (id int)' + ';\n' + 'drop table legacy_carts' + ';\n' + 'truncate sessions';
const FLAGS = [
  { statement: 1, reason: 'drop' },
  { statement: 2, reason: 'truncate' },
] as const;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function mount(): Promise<{ app: TestApp; newTabs: unknown[] }> {
  const newTabs: unknown[] = [];
  const stubs = defineFeature({
    id: 'stubs',
    commands: [{ id: 'query.newTab', title: 'stub', run: (args) => void newTabs.push(args) }],
  });
  const features: FeatureEntry[] = [
    { feature, applet: 'database' },
    { feature: stubs, applet: null },
  ];
  const mounted = await mountTestApp({ features, catalogs: [catalog], scenario: 'projects' });
  await openConnection(mounted, CONNECTION_IDS.localSqlite);
  app = mounted;
  return { app: mounted, newTabs };
}

/** Every request the window sends for a core method. */
function watchRequests(target: TestApp, method: string): unknown[] {
  const seen: unknown[] = [];
  const transport = target.transport();
  const send = transport.send.bind(transport);
  transport.send = (message: RpcMessage) => {
    if (message.t === 'req' && message.method === method) seen.push(message.params);
    send(message);
  };
  return seen;
}

const review = (target: TestApp, args: Record<string, unknown>) =>
  target.shell.commands.execute('database.openSqlReview', {
    projectId: PROJECT_IDS.shop,
    environmentKey: 'local',
    payload: { sql: SQL, flags: FLAGS },
    ...args,
  });

const statements = () => [...document.querySelectorAll<HTMLElement>('[data-testid="sqlReview.statement"]')];

describe('database.openSqlReview', () => {
  it('shows the SQL with its flags under the deploy banner, in the environment’s connection, and runs nothing', async () => {
    const { app: mounted } = await mount();
    const runs = watchRequests(mounted, 'query.run');
    await review(mounted, { targetId: CONNECTION_IDS.localSqlite });
    await waitFor('sqlReview.tab');
    await settle(50);
    expect(byTestId('sqlReview.banner')?.textContent).toContain('This SQL runs on deploy, not here');
    expect(byTestId('sqlReview.context')?.textContent).toContain('shop · Local');
    expect(statements()).toHaveLength(3);
    expect(statements().map((el) => el.dataset['flagged'])).toEqual(['false', 'true', 'true']);
    expect(statements()[1]?.textContent).toContain('Drops');
    expect(statements()[2]?.textContent).toContain('Truncates');
    expect(mounted.shell.tabs.active()).toMatchObject({
      type: 'sqlReview',
      connectionId: CONNECTION_IDS.localSqlite,
    });
    expect(runs).toEqual([]);
    // UI-27 (board NebSqlReview): stat tiles count the statements and the flagged ones; a flagged card is ringed.
    const stat = (id: string): string =>
      byTestId(`sqlReview.stat.${id}`)?.querySelector('[data-slot="stat-tile-value"]')?.textContent?.trim() ??
      '';
    expect([stat('statements'), stat('flagged')]).toEqual(['3', '2']);
    expect(statements()[1]?.querySelector('[data-slot="card"]')?.className).toContain('var(--danger)');
  });

  it('has no control that runs the SQL', async () => {
    const { app: mounted } = await mount();
    await review(mounted, { targetId: CONNECTION_IDS.localSqlite });
    const tab = await waitFor('sqlReview.tab');
    const controls = [...tab.querySelectorAll('button')].map((b) => b.dataset['testid']);
    expect(controls).toEqual(['sqlReview.copy', 'sqlReview.openAsQuery']);
    expect(tab.textContent).not.toMatch(/\bRun\b/);
  });

  it('opens an unsaved query tab with the SQL that runs nothing', async () => {
    const { app: mounted, newTabs } = await mount();
    await review(mounted, { targetId: CONNECTION_IDS.localSqlite });
    await waitFor('sqlReview.tab');
    expect(reasonOf('sqlReview.openAsQuery')).toBeNull();
    byTestId('sqlReview.openAsQuery')?.click();
    await settle(50);
    expect(newTabs).toEqual([{ sql: SQL, connectionId: CONNECTION_IDS.localSqlite }]);
  });

  it('copies the SQL', async () => {
    const { app: mounted } = await mount();
    const write = vi.spyOn(mounted.shell.featureContext.platform.clipboard, 'writeText').mockResolvedValue();
    await review(mounted, { targetId: CONNECTION_IDS.localSqlite });
    await waitFor('sqlReview.tab');
    byTestId('sqlReview.copy')?.click();
    await settle(50);
    expect(write).toHaveBeenCalledWith(SQL);
  });

  it('ignores a flag past the last statement', async () => {
    const { app: mounted } = await mount();
    await review(mounted, {
      targetId: CONNECTION_IDS.localSqlite,
      payload: { sql: SQL, flags: [{ statement: 9, reason: 'drop' }] },
    });
    await waitFor('sqlReview.tab');
    expect(statements().map((el) => el.dataset['flagged'])).toEqual(['false', 'false', 'false']);
  });

  it('still shows the SQL without the environment’s connection, and can’t open it as a query', async () => {
    const { app: mounted, newTabs } = await mount();
    // prod-eu is production's connection, not local's.
    await review(mounted, { targetId: CONNECTION_IDS.prodEu });
    await waitFor('sqlReview.tab');
    expect(byTestId('sqlReview.noConnection')).not.toBeNull();
    expect(inert('sqlReview.openAsQuery')).toBe(true);
    // A disabled button gets no pointer events: its wrapper says why (with a connection, it says nothing).
    expect(reasonOf('sqlReview.openAsQuery')).toBe('No database connection is linked to this environment');
    expect(mounted.shell.tabs.active()?.payload).toMatchObject({ connectionId: null });
    byTestId('sqlReview.openAsQuery')?.click();
    await settle(50);
    expect(newTabs).toEqual([]);
  });

  it('takes nothing but the SQL and its flags', async () => {
    const { app: mounted } = await mount();
    await expect(
      review(mounted, { targetId: CONNECTION_IDS.localSqlite, payload: { sql: SQL, flags: [], run: true } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(byTestId('sqlReview.tab')).toBeNull();
  });
});
