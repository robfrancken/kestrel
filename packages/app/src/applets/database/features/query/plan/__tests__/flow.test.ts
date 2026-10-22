import { suiteError, type DriverCapabilities } from '@suite/contracts';
import type { CoreClient, RpcMessage } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';

import type { TestApp } from '#app/shell/__tests__/harness';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { ExecutionConfirmRequest, FeatureContext } from '#app/shell/types';
import catalog from '#app/applets/database/features/query/locales/en.json';
import { queryTabs } from '#app/applets/database/features/query/stores/query-tabs';
import {
  CONNECTION_IDS,
  mountQuery,
  newTab,
  settle,
  until,
} from '#app/applets/database/features/query/__tests__/helpers';
import { createPlanFlow } from '../flow';

// WP 5.9 plan Task F1a: the visual plan's flow in the query tab. explain.plan on the tab's session for the selection
// or the statement at the cursor, ANALYZE only when asked for and confirmed, and the text EXPLAIN for a driver without
// plans.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

type Confirm = (request: ExecutionConfirmRequest) => Promise<boolean>;

function stubConfirm(
  a: TestApp,
  answer: boolean | (() => Promise<boolean>),
): ReturnType<typeof vi.fn<Confirm>> {
  const confirm = vi.fn<Confirm>(() => (typeof answer === 'boolean' ? Promise.resolve(answer) : answer()));
  a.shell.services.register('executionConfirm', { confirm });
  return confirm;
}

/** Every request the window sends for a core method, by its params; `hold` keeps them from the core. */
function watchRequests(
  target: TestApp,
  method: string,
  options: { hold?: boolean } = {},
): { params: Record<string, unknown>[]; cancels: number[] } {
  const seen = { params: [] as Record<string, unknown>[], cancels: [] as number[] };
  const ids = new Set<number>();
  const transport = target.transport();
  const send = transport.send.bind(transport);
  transport.send = (message: RpcMessage) => {
    if (message.t === 'req' && message.method === method) {
      seen.params.push(message.params as Record<string, unknown>);
      ids.add(message.id);
      if (options.hold) return;
    }
    if (message.t === 'cancel' && ids.has(message.id)) seen.cancels.push(message.id);
    send(message);
  };
  return seen;
}

function watchToasts(target: TestApp): { kind: string; title: string }[] {
  const shown: { kind: string; title: string }[] = [];
  vi.spyOn(target.shell.toasts, 'show').mockImplementation((options) => {
    shown.push({ kind: options.kind, title: options.title });
  });
  return shown;
}

/** Sets the connection's safe mode to confirmAll. */
async function confirmAll(target: TestApp, id: string): Promise<void> {
  const core = target.shell.core.client;
  const {
    order: _o,
    storedSecrets: _s,
    createdAt: _c,
    updatedAt: _u,
    lastUsedAt: _l,
    ...draft
  } = await core.connections.get({ id });
  void [_o, _s, _c, _u, _l];
  await core.connections.save({ draft: { ...draft, safeMode: 'confirmAll' } });
}

describe('the plan flow', () => {
  it('explains the statement at the cursor without analyze', async () => {
    app = await mountQuery();
    const requests = watchRequests(app, 'explain.plan');
    const runs = watchRequests(app, 'query.run');
    const tab = await newTab(app, { sql: 'SELECT 1;\nSELECT * FROM orders;' });
    tab.setCursor({ offset: 14, selection: null });
    await app.shell.commands.execute('query.explainVisual', { tabId: tab.id });
    await until(() => tab.plan.value?.status === 'done');
    expect(requests.params).toHaveLength(1);
    expect(requests.params[0]).toMatchObject({ sql: 'SELECT * FROM orders', sessionKey: `tab:${tab.id}` });
    expect(requests.params[0]).not.toHaveProperty('analyze');
    expect(runs.params).toEqual([]);
    expect(tab.plan.value).toMatchObject({ sql: 'SELECT * FROM orders', sqlOffset: 10, analyze: false });
    expect(tab.plan.value?.plan?.root.children.length).toBeGreaterThan(0);
    expect(tab.flow.active.value).toBe('plan');
    expect(tab.running.value).toBe(false);
  });

  it('ANALYZE asks with the note and runs only when confirmed', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const requests = watchRequests(app, 'explain.plan');
    const tab = await newTab(app, { sql: 'SELECT * FROM orders' });
    const refuse = stubConfirm(app, false);
    expect(await tab.planFlow.explain({ analyze: true })).toBe('cancelled');
    expect(refuse).toHaveBeenCalledTimes(1);
    expect(refuse.mock.calls[0]?.[0]).toMatchObject({
      status: 'needsConfirmation',
      origin: 'editor',
      note: catalog.query.plan.analyzeNote,
    });
    expect(requests.params).toHaveLength(1);
    expect(requests.params[0]).toMatchObject({ analyze: true });
    expect(requests.params[0]).not.toHaveProperty('confirmationToken');

    stubConfirm(app, true);
    expect(await tab.planFlow.explain({ analyze: true })).toBe('done');
    expect(requests.params).toHaveLength(3);
    expect(requests.params[2]).toMatchObject({ analyze: true });
    expect(typeof requests.params[2]?.['confirmationToken']).toBe('string');
    expect(tab.plan.value?.plan?.analyzed).toBe(true);
  });

  it('a plan-only explain asks without the note at confirmAll', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    await confirmAll(app, CONNECTION_IDS.prodEu);
    const tab = await newTab(app, { sql: 'SELECT * FROM orders' });
    const confirm = stubConfirm(app, true);
    expect(await tab.planFlow.explain({ analyze: false })).toBe('done');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).not.toHaveProperty('note');
  });

  it('a cancelled confirmation leaves the previous plan', async () => {
    app = await mountQuery({ connectionId: CONNECTION_IDS.prodEu });
    const tab = await newTab(app, { sql: 'SELECT * FROM orders' });
    expect(await tab.planFlow.explain({ analyze: false })).toBe('done');
    const before = tab.plan.value;
    tab.flow.select('messages');
    stubConfirm(app, false);
    expect(await tab.planFlow.explain({ analyze: true })).toBe('cancelled');
    expect(tab.plan.value).toBe(before);
    expect(tab.flow.active.value).toBe('messages');
    expect(tab.running.value).toBe(false);
  });

  it('falls back to the text explain without explainPlan', async () => {
    app = await mountQuery();
    const connections = useConnectionsStore();
    const info = connections.infos[CONNECTION_IDS.localSqlite];
    if (!info) throw new Error('not open');
    connections.opened({ ...info, capabilities: { ...info.capabilities, features: [] } });
    const plans = watchRequests(app, 'explain.plan');
    const runs = watchRequests(app, 'query.run');
    const tab = await newTab(app, { sql: 'SELECT 1 AS a;' });
    expect(await tab.planFlow.explain({ analyze: false })).toBe('fallback');
    await until(() => tab.run.value?.finished === true);
    expect(plans.params).toEqual([]);
    expect(runs.params[0]).toMatchObject({ options: { explain: true } });
    expect(tab.plan.value).toBeNull();
  });

  it('refuses a selection of two statements with a toast', async () => {
    app = await mountQuery();
    const toasts = watchToasts(app);
    const requests = watchRequests(app, 'explain.plan');
    const tab = await newTab(app, { sql: 'SELECT 1; DELETE FROM orders' });
    tab.setCursor({ offset: 0, selection: { from: 0, to: 28 } });
    expect(await tab.planFlow.explain({ analyze: false })).toBe('failed');
    expect(toasts).toEqual([{ kind: 'error', title: catalog.query.plan.oneStatement }]);
    expect(requests.params).toEqual([]);
    expect(tab.plan.value).toBeNull();
  });

  it('marks an error with a position in the editor, at the statement’s offset', async () => {
    const marks: [number, string][] = [];
    const error = suiteError('QUERY_ERROR', 'no such column: nope', { position: { offset: 7 } });
    const flow = createPlanFlow({
      ctx: {
        core: { explain: { plan: () => Promise.reject(error) } } as unknown as CoreClient,
        services: {} as FeatureContext['services'],
        toasts: { show: () => undefined },
        i18n: { t: (key: string) => key },
      },
      connectionId: 'c1',
      sessionKey: 'tab:t1',
      running: shallowRef(false),
      flow: {
        active: shallowRef('messages'),
        select: () => undefined,
        runStatement: () => Promise.resolve('started'),
      },
      statement: () => ({ sql: 'SELECT nope FROM orders', offset: 10 }),
      dialect: () => 'sqlite',
      capabilities: () => ({ features: ['explainPlan'] }) as DriverCapabilities,
      mark: (offset, message) => void marks.push([offset, message]),
    });
    expect(await flow.explain({ analyze: false })).toBe('failed');
    expect(flow.state.value).toMatchObject({ status: 'failed', error: { code: 'QUERY_ERROR' } });
    expect(marks).toEqual([[17, 'no such column: nope']]);
  });

  it('query.cancel cancels a running plan', async () => {
    app = await mountQuery();
    const requests = watchRequests(app, 'explain.plan', { hold: true });
    const tab = await newTab(app, { sql: 'SELECT * FROM orders' });
    const outcome = tab.planFlow.explain({ analyze: false });
    await until(() => requests.params.length === 1);
    expect(app.shell.context.get('query.running')).toBe(true);
    await app.shell.commands.execute('query.cancel', { tabId: tab.id });
    expect(await outcome).toBe('cancelled');
    expect(requests.cancels).toHaveLength(1);
    expect(tab.plan.value?.status).toBe('cancelled');
    expect(tab.running.value).toBe(false);
  });

  it('closing the tab aborts its plan', async () => {
    app = await mountQuery();
    const requests = watchRequests(app, 'explain.plan', { hold: true });
    const tab = await newTab(app, { sql: 'SELECT * FROM orders' });
    const outcome = tab.planFlow.explain({ analyze: false });
    await until(() => requests.params.length === 1);
    await queryTabs()?.dispose(tab.id, true);
    expect(await outcome).toBe('cancelled');
    await settle();
    expect(requests.cancels).toHaveLength(1);
  });

  it('is busy while a plan or a run is going', async () => {
    app = await mountQuery();
    watchRequests(app, 'explain.plan', { hold: true });
    const tab = await newTab(app, { sql: 'SELECT * FROM orders' });
    void tab.planFlow.explain({ analyze: false });
    await until(() => tab.running.value);
    expect(await tab.planFlow.explain({ analyze: false })).toBe('busy');
    expect(await tab.flow.runStatement()).toBe('busy');
    tab.planFlow.cancel();
  });
});
