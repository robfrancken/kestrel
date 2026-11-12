import { afterEach, describe, expect, it, vi } from 'vitest';

import { explainState } from '#app/shared/lens';
import { CONNECTION_IDS } from '#app/shell/__tests__/harness';
import { canHandOff, handOff } from '../explain/handoff';
import { useRunsStore, type QueryEvent, type RunRecord } from '../stores/runs';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import { useWorkbenchUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  mountCode,
  openMenu,
  openScratchpad,
  otherWindow,
  PROJECT_IDS,
  settle,
  showCode,
  until,
  waitFor,
  watchParams,
  watchToasts,
  type TestApp,
} from './helpers';

// Query-lens design §4 (amended) and hand-off #2, C8b Task 3: Explain, Open and Open failing SQL hand a run's statement
// to the database applet on the connection of the run's own environment, with its values filled in by the core, and
// nothing runs on arrival. Review Focus 1–3: a cancelled prompt stops silently; every row of §4.2; values, honestly.
// Capture design §7 and query-lens §4.7 (13.20f): Explain hands the statement and its values to
// database.openSqlWithPlan as they are, and the database applet opens the connection and fills them in.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const N_PLUS_ONE = 'User::all()->each(fn ($u) => $u->posts->count());';
const POSTS = 'select * from "posts" where "posts"."user_id" = ? and "posts"."user_id" is not null';

/** Runs `code` in a scratchpad and resolves its finished record. */
async function runIn(name: string, code: string): Promise<RunRecord> {
  await openScratchpad(app as TestApp, name);
  const tab = useWorkbenchTabsStore().active;
  if (tab) useScratchpadsStore().editCode(tab.ref, code);
  await click('code.toolbar.run');
  const tabId = useWorkbenchTabsStore().activeId ?? '';
  await until(() => useRunsStore().current(tabId)?.finished != null);
  return useRunsStore().current(tabId)!;
}

/** Spies on commands; `connections.open` answers `opened` when given. */
function watchCommands(target: TestApp, opened?: boolean) {
  const commands = target.shell.commands;
  const real = commands.execute.bind(commands);
  const execute = vi.spyOn(commands, 'execute');
  if (opened !== undefined)
    execute.mockImplementation((id, args) =>
      id === 'connections.open' ? Promise.resolve(opened) : real(id, args),
    );
  return execute;
}

const callsOf = (execute: ReturnType<typeof watchCommands>, id: string): unknown[] =>
  execute.mock.calls.filter(([called]) => called === id).map(([, args]) => args);

/** A finished run record on a target, for driving handOff without a run. */
function record(target: RunRecord['target']): RunRecord {
  return {
    runId: 'run-x',
    startedAt: 0,
    events: [],
    finished: null,
    finishedAt: null,
    target,
    level: 'write',
    applyOf: null,
    expectWrites: null,
    scratchpad: '',
    output: {} as RunRecord['output'],
  };
}

const LOCAL = { kind: 'environment', projectId: PROJECT_IDS.shop, environmentKey: 'local' } as const;

describe('Explain in the database applet', () => {
  it('opens the posts query with = 1 filled in on the linked connection, and runs nothing', async () => {
    app = await mountCode();
    const run = await runIn('users', N_PLUS_ONE);
    const execute = watchCommands(app);
    const inlined = watchParams(app, 'code.queries.inline');
    const runs = watchParams(app, 'query.run');
    await app.shell.commands.execute('code.explainInDatabase', {
      payload: { runId: run.runId, queryIndex: 1 },
    });
    // The statement goes as the run captured it; the database applet opens the connection and fills the value in.
    expect(callsOf(execute, 'database.openSqlWithPlan')).toEqual([
      {
        projectId: PROJECT_IDS.shop,
        environmentKey: 'local',
        targetId: CONNECTION_IDS.localSqlite,
        payload: { sql: POSTS, bindings: [1], mode: 'plan' },
      },
    ]);
    // The new tab's own reopen of its connection may follow, in the background.
    expect(callsOf(execute, 'connections.open')[0]).toEqual({ connectionId: CONNECTION_IDS.localSqlite });
    expect(inlined).toEqual([{ connectionId: CONNECTION_IDS.localSqlite, sql: POSTS, bindings: [1] }]);
    expect(app.shell.workspace.activeApplet).toBe('database');
    expect((await waitFor('query.handoff.filled')).textContent).toContain(
      '1 value from the query is filled in',
    );
    await settle(50);
    expect(runs).toEqual([]);
  });

  it('is in each query’s ⋯ menu, and a group’s acts on its first member', async () => {
    app = await mountCode();
    await runIn('users', N_PLUS_ONE);
    await click('code.output.tab.queries');
    const execute = watchCommands(app, false);
    await openMenu('code.queries.group.0.menu');
    (await waitFor('code.queries.group.0.explain')).click();
    await until(() => callsOf(execute, 'code.explainInDatabase').length > 0);
    expect(callsOf(execute, 'code.explainInDatabase')).toEqual([
      { payload: { runId: expect.any(String) as string, queryIndex: 1 } },
    ]);
  });

  it('stops without a toast when connections.open says no', async () => {
    app = await mountCode();
    const run = await runIn('users', N_PLUS_ONE);
    const execute = watchCommands(app, false);
    const toasts = watchToasts(app);
    const inlined = watchParams(app, 'code.queries.inline');
    await app.shell.commands.execute('code.explainInDatabase', {
      payload: { runId: run.runId, queryIndex: 1 },
    });
    // The database applet's command asked, and stopped: no values asked for, no tab, no toast.
    expect(callsOf(execute, 'database.openSqlWithPlan')).toHaveLength(1);
    expect(inlined).toEqual([]);
    expect(byTestId('query.handoff.banner')).toBeNull();
    expect(toasts).toEqual([]);
  });

  it("uses the run's environment, not the window's", async () => {
    app = await mountCode();
    const run = await runIn('users', N_PLUS_ONE);
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'staging' });
    const execute = watchCommands(app, false);
    await app.shell.commands.execute('code.explainInDatabase', {
      payload: { runId: run.runId, queryIndex: 1 },
    });
    expect(callsOf(execute, 'connections.open')).toEqual([{ connectionId: CONNECTION_IDS.localSqlite }]);
  });
});

describe('values, honestly', () => {
  const query = (patch: Partial<QueryEvent>): QueryEvent => ({
    type: 'query',
    sql: 'select * from users where id = ?',
    bindings: [1],
    timeMs: 1,
    connection: 'sqlite',
    driver: 'sqlite',
    ...patch,
  });

  it('offers Explain for statements with a plan, and turns it off with the reason', () => {
    expect(explainState(query({}))).toBe('on');
    expect(explainState(query({ sql: 'with t as (select 1) select * from t' }))).toBe('on');
    expect(explainState(query({ sql: '/* x */ update users set name = ? where id = ?' }))).toBe('on');
    expect(explainState(query({ sql: 'replace into users values (?)', driver: 'mysql' }))).toBe('on');
    expect(explainState(query({ altered: true }))).toBe('altered');
    expect(explainState(query({ sql: 'select * from users where id = :id' }))).toBe('namedPlaceholders');
    expect(explainState(query({ sql: 'select * from users where id = $1', driver: 'pgsql' }))).toBe(
      'namedPlaceholders',
    );
    expect(explainState(query({ sql: 'pragma table_info(users)' }))).toBeNull();
    expect(explainState(query({ sql: 'create table t (id int)' }))).toBeNull();
  });

  it('opens the tab with the placeholders, and the database applet names the reason they weren’t filled in', async () => {
    app = await mountCode();
    await showCode(app);
    const execute = watchCommands(app);
    const toasts = watchToasts(app);
    await handOff('explain', record(LOCAL), {
      sql: 'select * from users where id = ? and name = ?',
      bindings: [1],
      driver: 'sqlite',
    });
    expect(callsOf(execute, 'database.openSqlWithPlan')).toEqual([
      expect.objectContaining({
        payload: { sql: 'select * from users where id = ? and name = ?', bindings: [1], mode: 'plan' },
      }),
    ]);
    expect((await waitFor('query.handoff.unfilled')).textContent).toContain('1 value wasn’t filled in');
    expect((await waitFor('query.handoff.reason')).textContent).toContain(
      'a different number of placeholders than values',
    );
    expect(toasts.filter((toast) => toast.kind === 'warning')).toEqual([]);
  });

  it('still opens the tab with the placeholders when there are more values than a hand-off carries', async () => {
    app = await mountCode();
    await showCode(app);
    const execute = watchCommands(app);
    const bindings = Array.from({ length: 1_001 }, () => 1);
    await handOff('explain', record(LOCAL), {
      sql: 'select * from users where id in (?)',
      bindings,
      driver: 'sqlite',
    });
    const sent = callsOf(execute, 'database.openSqlWithPlan') as {
      payload: { sql: string; bindings: unknown[] };
    }[];
    expect(sent).toHaveLength(1);
    expect(sent[0]?.payload.sql).toBe('select * from users where id in (?)');
    // The catalogue takes at most 1,000 values; the database applet says it couldn't fill them in.
    expect(sent[0]?.payload.bindings).toHaveLength(1000);
    expect(await waitFor('query.handoff.reason')).not.toBeNull();
  });

  it('keeps the placeholders of altered values, without asking the core', async () => {
    app = await mountCode();
    await showCode(app);
    const execute = watchCommands(app);
    const toasts = watchToasts(app);
    const inlined = watchParams(app, 'code.queries.inline');
    await handOff('open', record(LOCAL), {
      sql: 'select * from users where id = ?',
      bindings: ['x…'],
      driver: 'sqlite',
      altered: true,
    });
    expect(inlined).toEqual([]);
    expect(callsOf(execute, 'query.newTab')).toEqual([
      { sql: 'select * from users where id = ?', connectionId: CONNECTION_IDS.localSqlite },
    ]);
    expect(toasts.map((toast) => toast.description)).toContain(
      'A value was cut or changed when it was captured, so the query keeps its placeholders.',
    );
  });
});

describe('Open in the database applet', () => {
  it('opens a plain query tab with the values filled in', async () => {
    app = await mountCode();
    const run = await runIn('users', N_PLUS_ONE);
    const execute = watchCommands(app);
    await app.shell.commands.execute('code.openInDatabase', { runId: run.runId, queryIndex: 2 });
    expect(callsOf(execute, 'query.newTab')).toEqual([
      { sql: expect.stringContaining('"user_id" = 2 ') as string, connectionId: CONNECTION_IDS.localSqlite },
    ]);
    expect(callsOf(execute, 'database.openSqlWithPlan')).toEqual([]);
  });

  it('is hidden without the database applet’s query tabs, and for a driver without an engine', async () => {
    app = await mountCode({ without: ['query'] });
    await runIn('users', N_PLUS_ONE);
    await click('code.output.tab.queries');
    await openMenu('code.queries.0.menu');
    expect(await waitFor('code.queries.0.copySql')).not.toBeNull();
    expect(byTestId('code.queries.0.open')).toBeNull();
    expect(byTestId('code.queries.0.explain')).toBeNull();
    expect(canHandOff('open', 'sqlsrv')).toBe(false);
  });
});

describe('the connection picker', () => {
  async function unlinkLocal(target: TestApp): Promise<void> {
    await otherWindow(target).projects.unlink({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
      applet: 'database',
      kind: 'connection',
      targetId: CONNECTION_IDS.localSqlite,
    });
  }

  it('without a link, lists fitting saved connections and links the choice before going on', async () => {
    app = await mountCode();
    const run = await runIn('users', N_PLUS_ONE);
    await unlinkLocal(app);
    const execute = watchCommands(app, false);
    const done = app.shell.commands.execute('code.explainInDatabase', {
      payload: { runId: run.runId, queryIndex: 1 },
    });
    expect((await waitFor('code.picker.reason')).textContent).toContain(
      'Local has no database connection linked',
    );
    expect(byTestId(`code.picker.option.${CONNECTION_IDS.localSqlite}`)).not.toBeNull();
    expect(byTestId('code.picker.link')?.getAttribute('data-state')).toBe('checked');
    expect(byTestId('code.picker')?.textContent).toContain('Link to shop · Local');
    // Its row shows its tag, which is the environment's: no warning.
    const row = byTestId(`code.picker.option.${CONNECTION_IDS.localSqlite}`)?.parentElement;
    expect(row?.querySelector('[data-testid="shared.environmentBadge.local"]')).not.toBeNull();
    expect(byTestId('code.picker.tagWarning')).toBeNull();
    await click('code.picker.continue');
    await done;
    const resolved = await otherWindow(app).projects.resolve({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
    });
    expect(resolved.links.map((l) => l.targetId)).toContain(CONNECTION_IDS.localSqlite);
    expect(callsOf(execute, 'connections.open')).toEqual([{ connectionId: CONNECTION_IDS.localSqlite }]);
  });

  it('goes on without linking when the box is cleared, and stops when cancelled', async () => {
    app = await mountCode();
    const run = await runIn('users', N_PLUS_ONE);
    await unlinkLocal(app);
    const execute = watchCommands(app, false);
    const args = { payload: { runId: run.runId, queryIndex: 1 } };
    let done = app.shell.commands.execute('code.explainInDatabase', args);
    await click('code.picker.link');
    await click('code.picker.continue');
    await done;
    const resolved = await otherWindow(app).projects.resolve({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'local',
    });
    expect(resolved.links.map((l) => l.targetId)).not.toContain(CONNECTION_IDS.localSqlite);
    expect(callsOf(execute, 'connections.open')).toHaveLength(1);

    done = app.shell.commands.execute('code.explainInDatabase', args);
    await click('code.picker.cancel');
    await done;
    expect(callsOf(execute, 'connections.open')).toHaveLength(1);
  });

  it('starts Link unticked, with a warning, for a connection tagged for another environment', async () => {
    app = await mountCode();
    await showCode(app);
    const execute = watchCommands(app, false);
    const links = watchParams(app, 'projects.link');
    const done = handOff('explain', record(LOCAL), { sql: 'select 1', bindings: [], driver: 'pgsql' });
    await waitFor(`code.picker.option.${CONNECTION_IDS.prodEu}`);
    const row = byTestId(`code.picker.option.${CONNECTION_IDS.prodEu}`)?.parentElement;
    expect(row?.querySelector('[data-testid="shared.environmentBadge.production"]')).not.toBeNull();
    expect(byTestId('code.picker.link')?.getAttribute('data-state')).toBe('unchecked');
    expect(byTestId('code.picker.tagWarning')?.textContent).toContain(
      'This connection is tagged Production, and Local is tagged Local.',
    );
    await click('code.picker.continue');
    await done;
    expect(links).toEqual([]);
    expect(callsOf(execute, 'connections.open')).toEqual([{ connectionId: CONNECTION_IDS.prodEu }]);
  });

  it('links a connection of another tag only when the box is ticked on purpose', async () => {
    app = await mountCode();
    await showCode(app);
    watchCommands(app, false);
    const links = watchParams(app, 'projects.link');
    const done = handOff('explain', record(LOCAL), { sql: 'select 1', bindings: [], driver: 'pgsql' });
    await click('code.picker.link');
    expect(byTestId('code.picker.link')?.getAttribute('data-state')).toBe('checked');
    await click('code.picker.continue');
    await done;
    expect(links).toEqual([
      expect.objectContaining({ environmentKey: 'local', targetId: CONNECTION_IDS.prodEu }) as unknown,
    ]);
  });

  it('explains an engine mismatch', async () => {
    app = await mountCode();
    await showCode(app);
    const execute = watchCommands(app, false);
    const done = handOff('explain', record(LOCAL), { sql: 'select 1', bindings: [], driver: 'pgsql' });
    expect((await waitFor('code.picker.reason')).textContent).toContain(
      'This query ran on pgsql, and no connection linked to Local runs that.',
    );
    expect(byTestId(`code.picker.option.${CONNECTION_IDS.prodEu}`)).not.toBeNull();
    await click('code.picker.cancel');
    await done;
    expect(callsOf(execute, 'connections.open')).toEqual([]);
  });

  it('offers a menu of several linked connections, without the link box', async () => {
    app = await mountCode();
    await otherWindow(app).projects.link({
      projectId: PROJECT_IDS.shop,
      environmentKey: 'staging',
      applet: 'database',
      kind: 'connection',
      targetId: CONNECTION_IDS.devMaria,
    });
    await showCode(app);
    const execute = watchCommands(app, false);
    const staging = { ...LOCAL, environmentKey: 'staging' };
    const done = handOff('explain', record(staging), {
      sql: 'select 1',
      bindings: [],
      driver: 'mysql',
      database: 'shop',
    });
    expect((await waitFor('code.picker')).textContent).toContain('Choose a linked connection');
    expect(byTestId('code.picker.link')).toBeNull();
    await click(`code.picker.option.${CONNECTION_IDS.devMaria}`);
    await click('code.picker.continue');
    await done;
    expect(callsOf(execute, 'connections.open')).toEqual([{ connectionId: CONNECTION_IDS.devMaria }]);
  });

  it('outside a Project, offers saved connections without the link box', async () => {
    app = await mountCode();
    await showCode(app);
    const execute = watchCommands(app, false);
    const done = handOff('open', record({ kind: 'none' }), {
      sql: 'select 1',
      bindings: [],
      driver: 'sqlite',
    });
    expect((await waitFor('code.picker.reason')).textContent).toContain('wasn’t in a Project environment');
    expect(byTestId('code.picker.link')).toBeNull();
    await click('code.picker.continue');
    await done;
    expect(callsOf(execute, 'connections.open')).toEqual([{ connectionId: CONNECTION_IDS.localSqlite }]);
  });

  it('says when nothing fits, and offers a new connection', async () => {
    app = await mountCode();
    await showCode(app);
    const execute = watchCommands(app);
    void useWorkbenchUiStore().pickConnection({
      reason: 'noLinks',
      options: [],
      driver: 'pgsql',
      environment: 'Local',
      linkTo: { project: 'shop', environment: 'Local', tag: 'local' },
    });
    expect((await waitFor('code.picker.empty')).textContent).toContain(
      'No saved connection fits this query (pgsql).',
    );
    expect(byTestId('code.picker.continue')).toBeNull();
    await click('code.picker.newConnection');
    expect(callsOf(execute, 'connections.new')).toEqual([undefined]);
    expect(useWorkbenchUiStore().connectionPicker).toBeNull();
  });
});

describe('Open failing SQL in the database applet', () => {
  it('opens the failing statement with its value filled in, marked at its error', async () => {
    app = await mountCode();
    await runIn('users', "DB::select('select * from missing_table where id = ?', [5]);");
    const execute = watchCommands(app);
    await click('code.exception.openFailingSql');
    await until(() => callsOf(execute, 'database.openSqlAtError').length > 0);
    expect(callsOf(execute, 'database.openSqlAtError')).toEqual([
      {
        projectId: PROJECT_IDS.shop,
        environmentKey: 'local',
        targetId: CONNECTION_IDS.localSqlite,
        payload: {
          sql: 'select * from missing_table where id = 5',
          bindings: [],
          position: { offset: 14, line: 1, column: 15 },
        },
      },
    ]);
    expect((await waitFor('query.handoff.banner')).textContent).toContain('failed at the marked place');
  });

  it('isn’t offered without the database applet', async () => {
    app = await mountCode({ without: ['query'] });
    await runIn('users', "DB::select('select * from missing_table where id = ?', [5]);");
    await waitFor('code.exception');
    expect(byTestId('code.exception.openFailingSql')).toBeNull();
  });
});
