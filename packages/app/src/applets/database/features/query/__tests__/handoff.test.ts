import { afterEach, describe, expect, it, vi } from 'vitest';

import { byTestId, mountTestApp, type TestApp } from '#app/shell/__tests__/harness';
import type { FeatureEntry } from '#app/shell/registry';
import { defineFeature, type CommandDefinition } from '#app/shell/types';
import feature from '../feature';
import catalog from '../locales/en.json';
import { queryTabs } from '../stores/query-tabs';
import { CONNECTION_IDS, controller, settle, until, waitFor } from './helpers';

// Hand-offs #1 and #2 (suite principles §5.3; query-lens design amendments 3 and 5, C8b Task 1): database.openSqlWithPlan
// and database.openSqlAtError open a pre-filled query tab on the connection they name and run nothing on arrival; only
// Show plan explains, once. A cancelled connection prompt stops them silently.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const SQL = "select * from posts where user_id = 1 and status = 'draft'";
const plan = (patch: Record<string, unknown> = {}) => ({
  targetId: CONNECTION_IDS.localSqlite,
  payload: { sql: SQL, bindings: [], mode: 'plan', ...patch },
});
const atError = (position: unknown, patch: Record<string, unknown> = {}) => ({
  targetId: CONNECTION_IDS.localSqlite,
  payload: { sql: 'select * from missing_table where id = 5', bindings: [], position, ...patch },
});

/** The query feature, plus stand-ins for other features' commands. */
async function mount(stubs: CommandDefinition<unknown>[] = []): Promise<TestApp> {
  const features: FeatureEntry[] = [{ feature, applet: 'database' }];
  if (stubs.length > 0)
    features.push({ feature: defineFeature({ id: 'stubs', commands: stubs }), applet: null });
  const mounted = await mountTestApp({ features, catalogs: [catalog] });
  await settle();
  return mounted;
}

/** Every request the window sends for a core method, by its params. */
function watchRequests(target: TestApp, method: string): unknown[] {
  const sent: unknown[] = [];
  const transport = target.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req' && message.method === method) sent.push(message.params);
    send(message);
  };
  return sent;
}

function watchToasts(target: TestApp): { kind: string; title: string }[] {
  const shown: { kind: string; title: string }[] = [];
  vi.spyOn(target.shell.toasts, 'show').mockImplementation((options) => {
    shown.push({ kind: options.kind, title: options.title });
  });
  return shown;
}

/** The query tabs there are now. */
const openTabs = (): number => queryTabs()?.all().length ?? 0;

const run = (target: TestApp, id: string, args: unknown): Promise<unknown> =>
  target.shell.commands.execute(id, args);

describe('database.openSqlWithPlan', () => {
  it('opens a query tab with the SQL on the connection it names, and runs nothing', async () => {
    app = await mount();
    const runs = watchRequests(app, 'query.run');
    const tabId = (await run(app, 'database.openSqlWithPlan', plan())) as string;
    const tab = await controller(tabId);
    expect(tab.text.value).toBe(SQL);
    expect(tab.connectionId).toBe(CONNECTION_IDS.localSqlite);
    expect(app.shell.workspace.activeConnectionId).toBe(CONNECTION_IDS.localSqlite);
    expect(tab.handoff.value).toEqual({ mode: 'plan', unfilled: 0, marked: false });
    const banner = await waitFor('query.handoff.banner');
    expect(banner.textContent).toContain('Nothing has run yet');
    expect(byTestId('query.handoff.showPlan')).not.toBeNull();
    expect(byTestId('query.handoff.unfilled')).toBeNull();
    await settle(50);
    expect(runs).toEqual([]);
    expect(tab.run.value).toBeNull();
  });

  it('explains once on Show plan, through query.explain, and closes the banner', async () => {
    app = await mount();
    const runs = watchRequests(app, 'query.run');
    const tab = await controller((await run(app, 'database.openSqlWithPlan', plan())) as string);
    (await waitFor('query.handoff.showPlan')).click();
    await until(() => runs.length > 0);
    await settle(50);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ options: { explain: true } });
    expect(tab.handoff.value).toBeNull();
    expect(byTestId('query.handoff.banner')).toBeNull();
  });

  it('prefers query.explainVisual when it is registered, asking for the plan alone', async () => {
    const visual: unknown[] = [];
    app = await mount([
      { id: 'query.explainVisual', title: 'query.category', run: (args) => void visual.push(args) },
    ]);
    const runs = watchRequests(app, 'query.run');
    const tabId = (await run(app, 'database.openSqlWithPlan', plan())) as string;
    await controller(tabId);
    (await waitFor('query.handoff.showPlan')).click();
    await until(() => visual.length > 0);
    expect(visual).toEqual([{ tabId, analyze: false }]);
    expect(runs).toEqual([]);
  });

  it('says how many values it could not fill in', async () => {
    app = await mount();
    const tab = await controller(
      (await run(app, 'database.openSqlWithPlan', plan({ bindings: [1, 'draft'] }))) as string,
    );
    expect(tab.handoff.value).toMatchObject({ unfilled: 2 });
    expect((await waitFor('query.handoff.unfilled')).textContent).toContain('2 values weren’t filled in');
  });

  it('closes its banner on ×', async () => {
    app = await mount();
    const tab = await controller((await run(app, 'database.openSqlWithPlan', plan())) as string);
    (await waitFor('query.handoff.close')).click();
    await settle();
    expect(tab.handoff.value).toBeNull();
    expect(byTestId('query.handoff.banner')).toBeNull();
  });

  it('stops without a toast when the connection prompt is cancelled', async () => {
    app = await mount([{ id: 'connections.open', title: 'query.category', run: () => false }]);
    const toasts = watchToasts(app);
    expect(await run(app, 'database.openSqlWithPlan', plan())).toBeNull();
    expect(openTabs()).toBe(0);
    expect(toasts).toEqual([]);
  });

  it('opens the connection through connections.open when it is there', async () => {
    const opened: unknown[] = [];
    app = await mount([
      {
        id: 'connections.open',
        title: 'query.category',
        run: async (args) => {
          opened.push(args);
          await app?.shell.core.client.connections.open({ id: CONNECTION_IDS.localSqlite });
          app?.shell.workspace.setActiveConnection(CONNECTION_IDS.localSqlite);
          return true;
        },
      },
    ]);
    const tabId = (await run(app, 'database.openSqlWithPlan', plan())) as string;
    // The tab's own reopen of its connection may follow, in the background.
    expect(opened[0]).toEqual({ connectionId: CONNECTION_IDS.localSqlite });
    expect((await controller(tabId)).text.value).toBe(SQL);
  });

  it('refuses arguments that do not fit the catalogue, and opens nothing', async () => {
    app = await mount();
    await expect(run(app, 'database.openSqlWithPlan', plan({ mode: 'run' }))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      run(app, 'database.openSqlWithPlan', { ...plan(), payload: { ...plan().payload, extra: 1 } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(openTabs()).toBe(0);
  });

  it('shows an error toast and opens nothing without a connection', async () => {
    app = await mount();
    const toasts = watchToasts(app);
    expect(await run(app, 'database.openSqlWithPlan', { payload: plan().payload })).toBeNull();
    expect(toasts).toEqual([{ kind: 'error', title: 'Choose a connection to open this SQL on' }]);
    expect(openTabs()).toBe(0);
  });

  it('describes itself for the link sheet and stays out of the Project overview', async () => {
    app = await mount();
    for (const id of ['database.openSqlWithPlan', 'database.openSqlAtError']) {
      const command = app.shell.registry.commands.get(id);
      expect(command?.palette).toBe(false);
      expect(command?.handoff?.describe?.({}, (key) => key)).toMatch(/^query\.handoff\.describe\./);
      expect(
        app.shell.commands.handoffsFor({ applet: 'database', kind: 'connection' }).map((c) => c.id),
      ).not.toContain(id);
    }
  });
});

describe('database.openSqlAtError', () => {
  it('opens the statement with a marker on the word at its error, and runs nothing', async () => {
    app = await mount();
    const runs = watchRequests(app, 'query.run');
    const tab = await controller(
      (await run(app, 'database.openSqlAtError', atError({ offset: 14, line: 1, column: 15 }))) as string,
    );
    expect(tab.text.value).toBe('select * from missing_table where id = 5');
    expect(tab.handoff.value).toEqual({ mode: 'atError', unfilled: 0, marked: true });
    expect(tab.errorMarkers.value).toEqual([
      { from: 14, to: 27, message: 'This statement failed at the marked place.' },
    ]);
    const banner = await waitFor('query.handoff.banner');
    expect(banner.textContent).toContain('This statement failed at the marked place.');
    expect(byTestId('query.handoff.showPlan')).toBeNull();
    await settle(50);
    expect(runs).toEqual([]);
  });

  it('clears the marker when its word is edited', async () => {
    app = await mount();
    const tab = await controller(
      (await run(app, 'database.openSqlAtError', atError({ offset: 14, line: 1, column: 15 }))) as string,
    );
    tab.setText('select * from missing_tables where id = 5');
    expect(tab.errorMarkers.value).toEqual([]);
  });

  it('says only that the statement failed when it has no position', async () => {
    app = await mount();
    const tab = await controller((await run(app, 'database.openSqlAtError', atError(null))) as string);
    expect(tab.handoff.value).toEqual({ mode: 'atError', unfilled: 0, marked: false });
    expect(tab.errorMarkers.value).toEqual([]);
    expect((await waitFor('query.handoff.banner')).textContent).toContain('This statement failed.');
  });

  it('ignores a position past the end of the SQL', async () => {
    app = await mount();
    const tab = await controller(
      (await run(app, 'database.openSqlAtError', atError({ offset: 400, line: 1, column: 401 }))) as string,
    );
    expect(tab.handoff.value).toMatchObject({ marked: false });
    expect(tab.errorMarkers.value).toEqual([]);
  });
});
