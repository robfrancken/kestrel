import type { DriverFeature, ServerProcess } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ExecutionConfirmRequest } from '#app/shell/types';
import { whyNot, type RowAction } from '../composables/actions';
import { disposeActivityTabs } from '../stores/activity';
import {
  CONNECTION_IDS,
  mountActivity,
  openActivity,
  rowOf,
  settle,
  until,
  type ActivityApp,
} from './helpers';

// The row actions (WP 5.10 plan §2.9, ACT-2): what can't run and why, the kill through the core's gate and the
// safety feature's confirmation, and Explain and Open in query tab handing the statement to a query tab.

let app: ActivityApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  disposeActivityTabs();
  vi.restoreAllMocks();
});

const process = (overrides: Partial<ServerProcess> = {}): ServerProcess => ({
  id: '4101',
  user: 'shop_app',
  database: 'shop',
  clientAddress: null,
  applicationName: null,
  state: 'active',
  query: 'SELECT 1',
  queryTruncated: false,
  backendStartedAt: null,
  queryStartedAt: null,
  durationMs: 10,
  wait: null,
  blockedBy: [],
  background: false,
  own: false,
  ...overrides,
});
const ALL: DriverFeature[] = ['processList', 'killProcess', 'explainPlan'];
const on = { features: ALL, readOnly: false };

describe('whyNot', () => {
  it('lets every action run on another session with a whole statement', () => {
    for (const action of ['copy', 'open', 'explain', 'cancelQuery', 'endSession'] as RowAction[])
      expect(whyNot(action, process(), on)).toBeNull();
  });

  it("refuses to stop the connection's own sessions, or anything on a read-only connection", () => {
    expect(whyNot('endSession', process({ own: true }), on)).toBe('serverActivity.why.own');
    expect(whyNot('cancelQuery', process(), { ...on, readOnly: true })).toBe('serverActivity.why.readOnly');
    expect(whyNot('endSession', process(), { ...on, features: ['processList'] })).toBe(
      'serverActivity.why.noKill',
    );
  });

  it('explains only one whole statement the server showed, on a driver that plans', () => {
    expect(whyNot('explain', process({ queryTruncated: true }), on)).toBe('serverActivity.why.cut');
    expect(whyNot('explain', process({ query: null }), on)).toBe('serverActivity.why.noQuery');
    expect(whyNot('explain', process(), { ...on, features: ['processList'] })).toBe(
      'serverActivity.why.noPlan',
    );
    expect(whyNot('copy', process({ query: null }), on)).toBe('serverActivity.why.noQuery');
  });
});

/** Answers the safety feature's confirmation with `answer`, recording what it was asked. */
function stubConfirm(a: ActivityApp, answer: boolean) {
  const asked: ExecutionConfirmRequest[] = [];
  a.shell.services.register('executionConfirm', {
    confirm: (request) => {
      asked.push(request);
      return Promise.resolve(answer);
    },
  });
  return asked;
}

function watchToasts(a: ActivityApp) {
  const shown: { kind: string; title: string }[] = [];
  vi.spyOn(a.shell.toasts, 'show').mockImplementation((options) => {
    shown.push({ kind: options.kind, title: options.title });
  });
  return shown;
}

async function selected(id: string) {
  if (!app) throw new Error('mount first');
  const tab = await openActivity(app);
  await until(() => rowOf(id) !== null);
  tab.selectedId.value = id;
  await settle();
  return tab;
}

const click = async (id: string): Promise<void> => {
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`)?.click();
  await settle(50);
};

describe('stopping a session', () => {
  it('ending a session on production asks, naming it, then ends it', async () => {
    app = await mountActivity();
    const asked = stubConfirm(app, true);
    const toasts = watchToasts(app);
    const tab = await selected('4101');
    await click('serverActivity.detail.endSession');
    await until(() => toasts.length > 0);
    expect(asked[0]).toMatchObject({
      origin: 'admin',
      action: 'End session',
      note: 'Ending the session rolls back its open transaction.',
      requireTypedName: true,
      process: { id: '4101', user: 'shop_app' },
    });
    expect(toasts).toEqual([{ kind: 'success', title: 'Session 4101 ended.' }]);
    await until(() => !(tab.sessions.value?.items ?? []).some((p) => p.id === '4101'));
  });

  it('a declined confirmation stops nothing', async () => {
    app = await mountActivity();
    stubConfirm(app, false);
    const toasts = watchToasts(app);
    const tab = await selected('4101');
    await click('serverActivity.detail.endSession');
    await settle(50);
    expect(toasts).toEqual([]);
    expect((tab.sessions.value?.items ?? []).some((p) => p.id === '4101')).toBe(true);
  });

  it('cancelling a query says which button does what', async () => {
    app = await mountActivity();
    vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(true);
    const asked = stubConfirm(app, true);
    const toasts = watchToasts(app);
    await selected('4102');
    await click('serverActivity.detail.cancelQuery');
    await until(() => toasts.length > 0);
    expect(asked[0]).toMatchObject({ action: "Stop this session's query", requireTypedName: false });
    expect(toasts).toEqual([{ kind: 'success', title: 'The query of session 4102 was cancelled.' }]);
  });

  it("asks before stopping another session's query, at any safety level; Cancel stops nothing", async () => {
    app = await mountActivity();
    const confirm = vi.spyOn(app.shell.dialogs, 'confirm').mockResolvedValue(false);
    const asked = stubConfirm(app, true);
    const toasts = watchToasts(app);
    await selected('4102');
    expect(
      document.querySelector('[data-testid="serverActivity.detail.cancelQuery"]')?.getAttribute('title'),
    ).toContain('with an error');
    await click('serverActivity.detail.cancelQuery');
    await settle(50);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Stop query', destructive: true }),
    );
    expect(confirm.mock.calls[0]?.[0].message).toContain('4102');
    // The core would have asked on this connection: nothing reached it.
    expect(asked).toEqual([]);
    expect(toasts).toEqual([]);
  });

  it('a second press while the question is open asks nothing more and stops nothing twice', async () => {
    app = await mountActivity();
    let answer: (yes: boolean) => void = () => undefined;
    const confirm = vi
      .spyOn(app.shell.dialogs, 'confirm')
      .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
    const asked = stubConfirm(app, true);
    const toasts = watchToasts(app);
    await selected('4102');
    await click('serverActivity.detail.cancelQuery');
    await click('serverActivity.detail.cancelQuery');
    expect(confirm).toHaveBeenCalledTimes(1);
    answer(true);
    await until(() => toasts.length > 0);
    expect(asked).toHaveLength(1);
    expect(toasts).toEqual([{ kind: 'success', title: 'The query of session 4102 was cancelled.' }]);
  });

  it('a session that ended meanwhile says so and refreshes', async () => {
    app = await mountActivity();
    stubConfirm(app, true);
    const toasts = watchToasts(app);
    const tab = await selected('4101');
    await click('serverActivity.detail.endSession');
    await until(() => toasts.length > 0);
    toasts.length = 0;
    tab.selectedId.value = '4101';
    const gone = tab.sessions.value;
    // The stale list still shows it; the core no longer has it.
    tab.sessions.value = gone
      ? { ...gone, items: [...gone.items, process({ id: '4101', own: false })] }
      : gone;
    await settle();
    await click('serverActivity.detail.endSession');
    await until(() => toasts.length > 0);
    expect(toasts).toEqual([{ kind: 'info', title: 'That session has already ended.' }]);
  });

  it("names the privilege a superuser's session needs", async () => {
    app = await mountActivity();
    stubConfirm(app, true);
    const toasts = watchToasts(app);
    const tab = await openActivity(app);
    document.querySelector<HTMLElement>('[data-testid="serverActivity.toolbar.hideBackground"]')?.click();
    await settle();
    await until(() => rowOf('17') !== null);
    tab.selectedId.value = '17';
    await settle();
    await click('serverActivity.detail.endSession');
    await until(() => toasts.length > 0);
    expect(toasts[0]).toEqual({
      kind: 'error',
      title: "You need superuser to stop other accounts' sessions.",
    });
  });
});

describe('handing a statement to a query tab', () => {
  it('opens the statement in a query tab on its database', async () => {
    app = await mountActivity();
    await selected('4102');
    await click('serverActivity.detail.open');
    expect(app.calls.get('query.newTab')).toEqual([
      {
        connectionId: CONNECTION_IDS.prodEu,
        sql: "UPDATE orders SET status = 'shipped' WHERE id = 9001",
        database: 'shop',
      },
    ]);
  });

  it('explains it: the plan from explain.running, shown beside the statement', async () => {
    app = await mountActivity();
    await selected('4102');
    await click('serverActivity.detail.explain');
    await until(() => (app?.calls.get('query.newTab') ?? []).length > 0);
    expect(app.calls.get('query.newTab')?.[0]).toMatchObject({
      sql: "UPDATE orders SET status = 'shipped' WHERE id = 9001",
      database: 'shop',
      plan: { analyzed: false },
    });
  });
});
