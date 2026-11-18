import type { RpcMessage } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId } from '#app/shell/__tests__/harness';
import { disposeActivityTabs } from '../stores/activity';
import { mountActivity, openActivity, settle, until, waitFor, type ActivityApp } from './helpers';

// The Locks and Server views (WP 5.10 plan §2.9, ACT-4): who holds and who waits, a lock's session and table one
// click away; the status summary, and the variables and status counters, read once per open and refresh.

let app: ActivityApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeActivityTabs();
  vi.restoreAllMocks();
});

/** Counts the requests for `method` the app sends. */
function requests(a: ActivityApp, method: string): { count: number } {
  const seen = { count: 0 };
  const transport = a.transport();
  const send = transport.send.bind(transport);
  transport.send = (message: RpcMessage) => {
    if (message.t === 'req' && message.method === method) seen.count++;
    send(message);
  };
  return seen;
}

const all = (id: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
const view = async (name: 'locks' | 'server'): Promise<void> => {
  const trigger = await waitFor(`serverActivity.view.${name}`);
  trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  trigger.click();
  await settle(30);
};

describe('the Locks view', () => {
  it('shows who holds and who waits, and only the waiting on request', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await view('locks');
    await until(() => tab.locks.value !== null && all('serverActivity.locks.row').length > 0);
    expect(all('serverActivity.locks.row')).toHaveLength(3);
    (await waitFor('serverActivity.locks.onlyWaiting')).click();
    await settle();
    expect(all('serverActivity.locks.row')).toHaveLength(1);
    expect(all('serverActivity.locks.session')[0]?.textContent?.trim()).toBe('4102');
  });

  it("reveals a lock's table in the explorer, and selects its session", async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await view('locks');
    await until(() => all('serverActivity.locks.relation').length > 0);
    all('serverActivity.locks.relation')[0]?.click();
    await settle();
    expect(app.calls.get('explorer.reveal')).toEqual([
      { ref: expect.objectContaining({ name: 'orders', kind: 'table', schema: 'public' }) as unknown },
    ]);
    all('serverActivity.locks.session')[0]?.click();
    await settle();
    expect(tab.payload.value.view).toBe('sessions');
    expect(tab.selectedId.value).toBe('4101');
  });
});

describe('the Server view', () => {
  it('summarises the server', async () => {
    app = await mountActivity();
    await openActivity(app);
    await view('server');
    await waitFor('serverActivity.server.version');
    expect(byTestId('serverActivity.server.version')?.textContent).toContain('PostgreSQL');
    expect(byTestId('serverActivity.server.connections')?.textContent).toMatch(/of 100/);
    expect(byTestId('serverActivity.server.replica')?.textContent).toContain('Primary with replicas');
    expect(byTestId('serverActivity.server.ssl')?.textContent).toMatch(/On|Off/);
  });

  it('lists the variables, then the status counters, searchable', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    await view('server');
    await until(() => (tab.variables.value?.length ?? 0) > 0);
    await settle();
    expect(all('serverActivity.variables.row').length).toBeGreaterThan(0);
    tab.variablesSearch.value = 'no such variable at all';
    await settle();
    expect(byTestId('serverActivity.variables.empty')?.textContent).toContain('No variables match');
    (await waitFor('serverActivity.empty.action')).click();
    await settle();
    expect(tab.variablesSearch.value).toBe('');
    tab.setVariablesKind('status');
    await until(() => tab.variables.value !== null);
    expect(tab.variablesKind.value).toBe('status');
  });

  it('reads the variables when the view opens and on refresh, never on the timer', async () => {
    app = await mountActivity();
    const tab = await openActivity(app);
    const asked = requests(app, 'activity.variables');
    await view('server');
    await until(() => tab.variables.value !== null);
    expect(asked.count).toBe(1);
    tab.update({ refreshSeconds: 2 });
    await settle(2200);
    expect(asked.count).toBe(1);
    await tab.refresh();
    expect(asked.count).toBe(2);
  });
});
