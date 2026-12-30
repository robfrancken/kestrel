import type { ConfirmationRequired } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, type TestApp } from '#app/shell/__tests__/harness';
import type { ExecutionConfirmRequest } from '#app/shell/types';
import {
  CONNECTION_IDS,
  mountQuery,
  newTab,
  settle,
  until,
  waitFor,
  watchRequests,
  watchToasts,
} from './helpers';
import { off } from '#app/shell/__tests__/tooltip';

// The values dialog (WP 5.13, PARAM-3): asked on every run with parameters, prefilled, sent typed as query.run's
// params, listed in the confirmation, remembered per tab and connection.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function type(id: string, value: string): Promise<void> {
  const input = (await waitFor(id)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
}

const value = (id: string): string => (byTestId(id) as HTMLInputElement | null)?.value ?? '';

async function runWith(values: Record<string, string>): Promise<void> {
  await waitFor('query.params.dialog');
  for (const [key, text] of Object.entries(values)) await type(`query.params.value.${key}`, text);
  (await waitFor('query.params.run')).click();
  await settle();
}

describe('query parameters', () => {
  it('asks for the values before a run with parameters, and sends them typed', async () => {
    app = await mountQuery();
    const requests = watchRequests(app, 'query.run');
    const tab = await newTab(app, { sql: 'SELECT :name AS a, ? AS b' });
    const running = tab.flow.runAll();
    await runWith({ name: "Ada's", '1': '42' });
    expect(await running).toBe('started');
    expect(requests.params[0]).toMatchObject({ params: { name: "Ada's", '1': 42 } });
    await until(() => tab.run.value?.finished === true);
    expect(tab.run.value?.messages[0]?.status).toBe('ok');
  });

  it('draws as the board: a tile, "Sent apart from the SQL", names as chips and NULL as a switch (UI-27, NebParams)', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT :name AS a' });
    void tab.flow.runAll();
    await waitFor('query.params.dialog');
    const dialog = byTestId('query.params.dialog');
    // The dialog's heading is just its words (UI design pass "Icon tiles").
    expect(dialog?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(byTestId('query.params.apart')?.textContent?.trim()).toBe('Sent apart from the SQL');
    // The parameter's name in mono, not a chip (calm-UI pass 17).
    expect(
      byTestId('query.params.row.name')?.querySelector('[data-slot="params-name"]')?.textContent?.trim(),
    ).toBe(':name');
    expect(byTestId('query.params.null.name')?.getAttribute('role')).toBe('switch');
    expect(byTestId('query.params.remembered')).not.toBeNull();
    (byTestId('query.params.cancel') as HTMLElement).click();
  });

  it('a cancelled dialog runs nothing', async () => {
    app = await mountQuery();
    const requests = watchRequests(app, 'query.run');
    const tab = await newTab(app, { sql: 'SELECT :id AS a' });
    const running = tab.flow.runAll();
    (await waitFor('query.params.cancel')).click();
    expect(await running).toBe('cancelled');
    expect(requests.params).toEqual([]);
  });

  it('says why Run is disabled while a value does not parse, and drops the reason once it does', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT :id AS a' });
    const running = tab.flow.runAll();
    const select = (await waitFor('query.params.type.id')) as HTMLSelectElement;
    select.value = 'number';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await type('query.params.value.id', 'abc');
    expect(byTestId('query.params.disabledReason')?.textContent?.trim()).toBe('Fix the value of :id first');
    expect(off('query.params.run')).toBe(true);
    await type('query.params.value.id', '42');
    expect(byTestId('query.params.disabledReason')).toBeNull();
    expect(off('query.params.run')).toBe(false);
    (await waitFor('query.params.cancel')).click();
    expect(await running).toBe('cancelled');
  });

  it('asks again on the next run, prefilled with the last values', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT :id AS a' });
    const first = tab.flow.runAll();
    await runWith({ id: '7' });
    await first;
    await until(() => tab.run.value?.finished === true);
    const second = tab.flow.runAll();
    await waitFor('query.params.dialog');
    expect(value('query.params.value.id')).toBe('7');
    (await waitFor('query.params.run')).click();
    expect(await second).toBe('started');
  });

  it('a new tab on the same connection is prefilled from the connection’s last values', async () => {
    app = await mountQuery();
    const one = await newTab(app, { sql: 'SELECT :id AS a' });
    const run = one.flow.runAll();
    await runWith({ id: '7' });
    await run;
    const two = await newTab(app, { sql: 'SELECT :id AS b' });
    void two.flow.runAll();
    await waitFor('query.params.dialog');
    expect(value('query.params.value.id')).toBe('7');
    (await waitFor('query.params.cancel')).click();
  });

  it('never stores a secret-looking value in the tab', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: 'SELECT :password AS p' });
    const run = tab.flow.runAll();
    await runWith({ password: 'hunter2' });
    await run;
    expect(JSON.stringify(app.shell.tabs.find((t) => t.id === tab.id)?.payload)).not.toContain('hunter2');
  });

  it('a run without parameters does not ask', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: "SELECT ':x' AS a" });
    expect(await tab.flow.runAll()).toBe('started');
    expect(byTestId('query.params.dialog')).toBeNull();
  });

  it('refuses more than 200 parameters without a dialog', async () => {
    app = await mountQuery();
    const sql = `SELECT ${Array.from({ length: 201 }, (_, i) => `:k${i}`).join(', ')}`;
    const tab = await newTab(app, { sql });
    expect(await tab.flow.runAll()).toBe('failed');
    expect(tab.failure.value?.message).toContain('201');
    expect(byTestId('query.params.dialog')).toBeNull();
  });

  it('sends the values with the token, and to the confirmation (Q6)', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const requests = watchRequests(app, 'query.run');
    const confirm = vi.fn<(request: ConfirmationRequired & ExecutionConfirmRequest) => Promise<boolean>>(() =>
      Promise.resolve(true),
    );
    app.shell.services.register('executionConfirm', { confirm });
    const tab = await newTab(app, { sql: 'DELETE FROM orders WHERE id = :id' });
    const running = tab.flow.runAll();
    await runWith({ id: '7' });
    expect(await running).toBe('started');
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ params: { id: 7 } });
    expect(requests.params.map((p) => p['params'])).toEqual([{ id: 7 }, { id: 7 }]);
    expect(requests.params[1]).toHaveProperty('confirmationToken');
  });

  it('says so in the messages when the core wrote the values into the SQL', async () => {
    app = await mountQuery();
    const tab = await newTab(app, { sql: '-- mock:inline-params\nSELECT :a AS a' });
    const run = tab.flow.runAll();
    await runWith({ a: '1' });
    await run;
    await until(() => tab.run.value?.finished === true);
    expect(tab.run.value?.messages[0]?.paramsInlined).toBe(true);
  });

  it('reopening a history entry seeds its values, not redacted ones', async () => {
    app = await mountQuery();
    app.mock.state.history.push({
      id: 'h-params',
      connectionId: CONNECTION_IDS.localSqlite,
      connectionName: 'local',
      database: null,
      sql: 'SELECT :id AS a, :password AS b',
      executedAt: '2099-01-01T00:00:00.000Z',
      durationMs: 1,
      status: 'ok',
      rowCount: 1,
      rowsAffected: null,
      errorMessage: null,
      origin: 'editor',
      params: { id: 7, password: '[redacted]' },
    });
    const id = (await app.shell.commands.execute('query.openHistoryEntry', {
      historyId: 'h-params',
    })) as string;
    const { controller } = await import('./helpers');
    const tab = await controller(id);
    void tab.flow.runAll();
    await waitFor('query.params.dialog');
    expect(value('query.params.value.id')).toBe('7');
    expect(value('query.params.value.password')).toBe('');
    (await waitFor('query.params.cancel')).click();
  });

  // Since 13.20f the core fills a hand-off's values into its SQL (handoff.test.ts), so they reach the run without the
  // values dialog. Its bindings seed the dialog only when they couldn't be filled in (params/__tests__/seed.test.ts).
  it('a hand-off whose SQL has only ? and matching bindings opens with them filled in, so Run asks nothing', async () => {
    app = await mountQuery();
    const id = (await app.shell.commands.execute('database.openSqlWithPlan', {
      targetId: CONNECTION_IDS.localSqlite,
      payload: { sql: 'SELECT ? AS a, ? AS b', bindings: [42, 'Ada'], mode: 'plan' },
    })) as string;
    const { controller } = await import('./helpers');
    const tab = await controller(id);
    expect(tab.handoff.value).toMatchObject({ unfilled: 0, filled: 2 });
    expect(tab.handoff.value?.seeded ?? 0).toBe(0);
    // A values dialog would hold the run open: none comes, and the run ends.
    const ran = tab.flow.runAll();
    await settle(200);
    expect(byTestId('query.params.dialog')).toBeNull();
    await ran;
  });

  it('a hand-off whose bindings do not match keeps them unfilled', async () => {
    app = await mountQuery();
    const id = (await app.shell.commands.execute('database.openSqlWithPlan', {
      targetId: CONNECTION_IDS.localSqlite,
      payload: { sql: 'SELECT :named AS a', bindings: [42], mode: 'plan' },
    })) as string;
    const { controller } = await import('./helpers');
    const tab = await controller(id);
    expect(tab.handoff.value).toMatchObject({ unfilled: 1 });
    expect(tab.handoff.value?.seeded ?? 0).toBe(0);
  });

  it('visual explain of a statement with parameters shows a toast and plans nothing (Q7)', async () => {
    app = await mountQuery();
    const toasts = watchToasts(app);
    const requests = watchRequests(app, 'explain.plan');
    const tab = await newTab(app, { sql: 'SELECT :id AS a' });
    await app.shell.commands.execute('query.explainVisual', { tabId: tab.id });
    expect(requests.params).toEqual([]);
    expect(toasts).toEqual([
      {
        kind: 'info',
        title: 'Visual explain can’t take parameters yet. Explain as text asks for their values.',
      },
    ]);
  });
});
