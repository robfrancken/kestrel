import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import { CONNECTION_IDS, mountQuery, newTab, settle, until, waitFor } from './helpers';
import type { QueryTab } from '../composables/tab-controller';

// WP 2.3 item 6 (SQL-11), acceptance criterion 6: the tab follows its session's transaction state, closing a tab
// mid-transaction asks commit, roll back or cancel, and closing always closes the session and results.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function runAll(a: TestApp, tab: QueryTab, sql: string): Promise<void> {
  tab.setText(sql);
  await a.shell.commands.execute('query.runAll', { tabId: tab.id });
  await until(() => tab.run.value?.finished === true);
  await settle();
}

const sessionState = (a: TestApp, tab: QueryTab) =>
  a.shell.core.client.sessions.state({
    connectionId: CONNECTION_IDS.localSqlite,
    sessionKey: `tab:${tab.id}`,
  });

describe('session and transactions', () => {
  it('shows the transaction state, following BEGIN, COMMIT and ROLLBACK', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    const indicator = await waitFor('query.toolbar.transaction');
    await runAll(app, tab, 'BEGIN;');
    await until(() => indicator.getAttribute('data-state') === 'active');
    expect(indicator.textContent).toContain('Transaction open');
    await runAll(app, tab, 'COMMIT;');
    await until(() => indicator.getAttribute('data-state') === 'idle');
    await runAll(app, tab, 'BEGIN;');
    await until(() => tab.session.value?.transaction === 'active');
    await runAll(app, tab, 'ROLLBACK;');
    await until(() => tab.session.value?.transaction === 'idle');
  });

  // WP 5.5 PR 6 (plan §2.12): an engine without transactions (ClickHouse) shows no transaction state at all.
  it('hides the transaction badge on an engine without transactions', async () => {
    app = await mountQuery();
    await newTab(app);
    await waitFor('query.toolbar.transaction');
    const info = app.shell.connections.activeInfo;
    if (info)
      app.shell.connections.opened({ ...info, capabilities: { ...info.capabilities, transactions: false } });
    await until(() => byTestId('query.toolbar.transaction') === null);
  });

  it.each(['commit', 'rollback'] as const)(
    'asks before closing a tab mid-transaction and honours %s',
    async (choice) => {
      app = await mountQuery();
      const tab = await newTab(app);
      await runAll(app, tab, 'BEGIN;');
      await until(() => tab.session.value?.transaction === 'active');
      const close = vi.spyOn(tab.sessionHandle, 'close');
      const closing = app.shell.tabs.close(tab.id);
      (await waitFor(`query.closeTransaction.${choice}`)).click();
      expect(await closing).toBe(true);
      expect(close).toHaveBeenCalledWith(choice);
      expect(app.shell.tabs.find((t) => t.id === tab.id)).toBeNull();
    },
  );

  it('keeps the tab and its transaction when closing is cancelled', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    await runAll(app, tab, 'BEGIN;');
    await until(() => tab.session.value?.transaction === 'active');
    const close = vi.spyOn(tab.sessionHandle, 'close');
    const closing = app.shell.tabs.close(tab.id);
    (await waitFor('query.closeTransaction.cancel')).click();
    expect(await closing).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(app.shell.tabs.find((t) => t.id === tab.id)).not.toBeNull();
    expect((await sessionState(app, tab)).transaction).toBe('active');
  });

  it('closes without asking when query.confirmCloseWithTransaction is off', async () => {
    app = await mountQuery();
    await app.shell.settings.set('query.confirmCloseWithTransaction', false);
    const tab = await newTab(app);
    await runAll(app, tab, 'BEGIN;');
    await until(() => tab.session.value?.transaction === 'active');
    expect(await app.shell.tabs.close(tab.id)).toBe(true);
    expect(byTestId('query.closeTransaction')).toBeNull();
  });

  // Hunt 8 F1: the transaction lives only in its session, which quitting ends (the tab's text comes back on the next
  // start, the transaction doesn't), so quitting asks how to end it, as closing the tab does.
  const quitAsk = async (a: TestApp, tab: QueryTab) => {
    const state = a.shell.workspace.tabs.find((t) => t.id === tab.id);
    if (!state) throw new Error(`No tab ${tab.id}`);
    return (await a.shell.registry.tabTypes.get('query')?.closing?.(state, 'quit')) ?? null;
  };

  it.each(['commit', 'rollback'] as const)(
    'asks before quitting mid-transaction and ends the transaction with %s before the app quits',
    async (choice) => {
      app = await mountQuery();
      const tab = await newTab(app);
      await runAll(app, tab, 'BEGIN;');
      await until(() => tab.session.value?.transaction === 'active');
      const close = vi.spyOn(tab.sessionHandle, 'close');
      const ask = await quitAsk(app, tab);
      expect(ask).not.toBeNull();
      const quitting = ask!();
      const dialog = await waitFor('query.closeTransaction');
      expect(dialog.textContent).toContain('Quit with an open transaction?');
      expect(byTestId(`query.closeTransaction.${choice}`)?.textContent).toContain('quit');
      (await waitFor(`query.closeTransaction.${choice}`)).click();
      expect(await quitting).toBe(true);
      expect(close).toHaveBeenCalledWith(choice);
      expect((await sessionState(app, tab)).transaction).toBe('idle');
      // The tab itself stays, for the next start.
      expect(app.shell.tabs.find((t) => t.id === tab.id)).not.toBeNull();
    },
  );

  it('keeps the app and the transaction when quitting is cancelled', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    await runAll(app, tab, 'BEGIN;');
    await until(() => tab.session.value?.transaction === 'active');
    const close = vi.spyOn(tab.sessionHandle, 'close');
    const quitting = (await quitAsk(app, tab))!();
    (await waitFor('query.closeTransaction.cancel')).click();
    expect(await quitting).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect((await sessionState(app, tab)).transaction).toBe('active');
  });

  it('asks nothing on quit without a transaction, or with query.confirmCloseWithTransaction off', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    await runAll(app, tab, 'SELECT 1 AS a;');
    expect(await quitAsk(app, tab)).toBeNull();
    await runAll(app, tab, 'BEGIN;');
    await until(() => tab.session.value?.transaction === 'active');
    await app.shell.settings.set('query.confirmCloseWithTransaction', false);
    expect(await quitAsk(app, tab)).toBeNull();
  });

  it('closes its session and results when the tab closes', async () => {
    app = await mountQuery();
    const tab = await newTab(app);
    await runAll(app, tab, 'SELECT 1 AS a;');
    const resultId = tab.run.value?.results[0]?.info.resultId ?? '';
    expect((await sessionState(app, tab)).open).toBe(true);
    expect(await app.shell.tabs.close(tab.id)).toBe(true);
    await settle(20);
    expect((await sessionState(app, tab)).open).toBe(false);
    await expect(app.shell.core.client.results.info({ resultId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });
});
