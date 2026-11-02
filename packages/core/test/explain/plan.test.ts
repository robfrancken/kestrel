import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError, type ConnectionConfig, type ExplainPlan, type ObjectRef } from '@suite/contracts';
import { fakeSql, type DriverDescriptor, type ExecuteOptions, type FakeDriver } from '@suite/driver-api';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { planStatement, type ExplainDeps, type ExplainPlanParams } from '#core/explain/plan';
import { savedGrantsOf } from '#core/files';
import { silentLogger } from '#core/index';
import { runtimeInternals } from '#core/runtime/internals';
import type { AppStore } from '#core/store/types';

import { windowA } from '../runtime/fakes';
import { setupQuery } from '../query/setup';

// explain.plan (WP 5.9 plan §2.1–§2.3, Task E2): one statement, a plan-only explain gated as the read it is and
// ANALYZE as the statement (with the protected connection's floor), ANALYZE inside a transaction it rolls back, then
// the cut, the relations and the highlights. The fake driver declares every feature; the savepoint case runs on
// SQLite, through a double that adds ANALYZE.

const ITEMS: ObjectRef = {
  connectionId: 'conn-1',
  database: 'postgres',
  schema: 'public',
  name: 'items',
  kind: 'table',
};

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

async function setup(
  options: {
    config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
    descriptor?: (fake: FakeDriver) => DriverDescriptor;
    beforeOpen?: (store: AppStore) => Promise<void>;
  } = {},
) {
  const query = await setupQuery(options);
  const internals = runtimeInternals(query.runtime);
  const deps: ExplainDeps = {
    safety: query.runtime.safety,
    store: query.store,
    logger: silentLogger,
    connections: internals.connections,
    protection: internals.protection,
  };
  const plan = (
    params: Partial<ExplainPlanParams> & { sql: string },
    signal = new AbortController().signal,
  ) => planStatement(deps, { connectionId: 'conn-1', sessionKey: 'tab:t1', ...params }, signal);
  const done = async (params: Partial<ExplainPlanParams> & { sql: string }): Promise<ExplainPlan> => {
    const answer = await plan(params);
    if (answer.status !== 'done') throw new Error(`expected a plan, got ${answer.status}`);
    return answer.plan;
  };
  const console = (origin?: string) =>
    query.events
      .of('console.entry')
      .map(({ payload }) => payload as { sql: string; origin: string; sessionKey: string })
      .filter((entry) => origin === undefined || entry.origin === origin);
  return { ...query, internals, deps, plan, done, console };
}

type Setup = Awaited<ReturnType<typeof setup>>;

/** Fills `items` with `rows` rows, and returns a read of it and an INSERT into it. */
async function items(t: Setup, rows = 3) {
  await t.runToEnd(fakeSql.generate({ schema: 'public', name: 'items' }, rows));
  const meta = await t.internals.connections.session('conn-1', 'meta');
  const structure = await meta.introspect('items', (i) => i.table(ITEMS));
  const dialect = t.internals.connections.ready('conn-1').dialect();
  const [insert = ''] = await dialect.rowChanges({
    ref: ITEMS,
    structure,
    keyColumns: structure.primaryKey ?? [],
    changes: [{ op: 'insert', values: { label: 'new' } }],
    returning: false,
  });
  return { read: await dialect.count({ ref: ITEMS, filters: null }), insert };
}

/** Changes the connection's safe mode or environment, once the seeding ran with neither in its way. */
function configure(t: Setup, change: Partial<Pick<ConnectionConfig, 'safeMode' | 'environment'>>): void {
  const config = t.store.connections.get('conn-1');
  if (!config) throw new Error('expected the connection');
  t.store.connections.save({ ...config, ...change });
}

const rowsOf = (t: Setup): number => t.fake.server.rows('postgres', 'public', 'items')?.length ?? -1;

/** The fake driver with `features` in place of every feature. */
const withFeatures =
  (...features: ('explainPlan' | 'explainAnalyze')[]) =>
  (fake: FakeDriver): DriverDescriptor => ({
    ...fake.descriptor,
    capabilitiesFor: (server) => ({ ...fake.descriptor.capabilitiesFor(server), features }),
  });

/** A SQLite connection through `descriptor`, its file chosen, with an empty `items (id, label)`. */
async function sqlite(descriptor: DriverDescriptor) {
  const folder = mkdtempSync(path.join(tmpdir(), 'suite-explain-'));
  folders.push(folder);
  // An empty file is a new SQLite database; it must exist to be chosen.
  const file = path.join(folder, 'plan.db');
  writeFileSync(file, '');
  const t = await setup({
    config: { engine: 'sqlite', file, host: null, port: null, database: null, user: null },
    descriptor: () => descriptor,
    beforeOpen: (store) =>
      savedGrantsOf({
        store,
        paths: { dataDir: folder, tempDir: folder, logsDir: folder },
        logger: silentLogger,
      }).grant('database', [file]),
  });
  await t.runToEnd('CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT)');
  return t;
}

const tabState = async (t: Setup) =>
  (await t.internals.connections.session('conn-1', 'tab:t1')).state().transaction;

/** The labels in `items`, as the tab sees them. */
async function labels(t: Setup): Promise<unknown[]> {
  const session = await t.internals.connections.session('conn-1', 'tab:t1');
  const found: unknown[] = [];
  await session.execute('SELECT label FROM items ORDER BY id', {
    origin: 'editor',
    signal: new AbortController().signal,
    batchSize: 100,
    onColumns: () => undefined,
    onRows: (rows) => {
      found.push(...rows.map((row) => row[0]));
      return Promise.resolve();
    },
  });
  return found;
}

/** `descriptor`, its sessions calling `hook` before each statement and after it succeeded. */
function hooked(
  descriptor: DriverDescriptor,
  hook: (sql: string, phase: 'before' | 'after') => void,
): DriverDescriptor {
  return {
    ...descriptor,
    connect: async (params, signal) => {
      const session = await descriptor.connect(params, signal);
      return new Proxy(session, {
        get(target, key) {
          if (key === 'execute')
            return async (sql: string, opts: ExecuteOptions) => {
              hook(sql, 'before');
              const result = await target.execute(sql, opts);
              hook(sql, 'after');
              return result;
            };
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function'
            ? (value as (...args: unknown[]) => unknown).bind(target)
            : value;
        },
      });
    },
  };
}

describe('gating', () => {
  it.each(['confirmWrites', 'readOnly'] as const)(
    'plans a write without running it or asking (%s)',
    async (safeMode) => {
      const t = await setup();
      const { insert } = await items(t);
      configure(t, { safeMode });
      const plan = await t.done({ sql: insert });
      expect(plan).toMatchObject({ engine: 'fake', analyzed: false });
      expect(rowsOf(t)).toBe(3);
    },
  );

  it('asks at confirmAll for a plan-only explain, as the EXPLAIN it is', async () => {
    const t = await setup();
    const { read } = await items(t);
    configure(t, { safeMode: 'confirmAll' });
    const asked = await t.plan({ sql: read });
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(asked.statements.map((s) => s.sql)).toEqual([`EXPLAIN ${read}`]);
    const answered = await t.plan({ sql: read, confirmationToken: asked.token });
    expect(answered.status).toBe('done');
  });

  it("a plan-only token can't confirm ANALYZE", async () => {
    const t = await setup();
    const { insert } = await items(t);
    configure(t, { safeMode: 'confirmAll' });
    const asked = await t.plan({ sql: insert });
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    await expect(
      t.plan({ sql: insert, analyze: true, confirmationToken: asked.token }),
    ).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    expect(rowsOf(t)).toBe(3);
  });

  it('an ANALYZE token is refused by query.run, and a query.run token by ANALYZE', async () => {
    // Review of #182, item 1: confirming a rolled-back ANALYZE must not confirm running the statement for real.
    const t = await setup();
    const { insert } = await items(t);
    configure(t, { safeMode: 'confirmWrites' });
    const run = { connectionId: 'conn-1', sessionKey: 'tab:t1' as const, sql: insert, sqlOffset: 0 };
    const analyzed = await t.plan({ sql: insert, analyze: true });
    if (analyzed.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    await expect(t.runner.run({ ...run, confirmationToken: analyzed.token }, windowA)).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    const ran = await t.runner.run(run, windowA);
    if (ran.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    await expect(t.plan({ sql: insert, analyze: true, confirmationToken: ran.token })).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    expect(rowsOf(t)).toBe(3);
  });

  it('ANALYZE of a write asks; the token runs it, inside a transaction it rolls back', async () => {
    const t = await setup();
    const { insert } = await items(t);
    configure(t, { safeMode: 'confirmWrites' });
    const asked = await t.plan({ sql: insert, analyze: true });
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(asked.statements.map((s) => s.sql)).toEqual([insert]);
    expect(rowsOf(t)).toBe(3);
    const answered = await t.plan({ sql: insert, analyze: true, confirmationToken: asked.token });
    expect(answered).toMatchObject({ status: 'done', plan: { analyzed: true, root: { actualRows: 1 } } });
    expect(rowsOf(t)).toBe(3);
  });

  it('explain.plan with origin ai and analyze asks for a write, at level off (WP 5.17)', async () => {
    const t = await setup();
    const { insert } = await items(t);
    configure(t, { safeMode: 'off' });
    const typed = t.console('editor').length;
    const asked = await t.plan({ sql: insert, analyze: true, origin: 'ai' });
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    const answered = await t.plan({
      sql: insert,
      analyze: true,
      origin: 'ai',
      confirmationToken: asked.token,
    });
    expect(answered).toMatchObject({ status: 'done', plan: { analyzed: true } });
    expect(t.console('ai').length).toBeGreaterThan(0);
    expect(t.store.history.search({ limit: 10 })[0]).toMatchObject({ origin: 'ai' });
    // A plan-only EXPLAIN is a read: the editor's rule, so level off doesn't ask.
    expect((await t.plan({ sql: insert, origin: 'ai' })).status).toBe('done');
    expect(t.console('editor')).toHaveLength(typed);
    expect(rowsOf(t)).toBe(3);
  });

  it('ANALYZE of a write on readOnly is rejected', async () => {
    const t = await setup();
    const { insert } = await items(t);
    configure(t, { safeMode: 'readOnly' });
    await expect(t.plan({ sql: insert, analyze: true })).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(rowsOf(t)).toBe(3);
  });

  it('ANALYZE of a SELECT on a protected connection asks', async () => {
    const t = await setup();
    const { read } = await items(t);
    configure(t, { environment: 'production', safeMode: 'default' });
    expect((await t.plan({ sql: read })).status).toBe('done');
    const asked = await t.plan({ sql: read, analyze: true });
    expect(asked).toMatchObject({ status: 'needsConfirmation', environment: 'production' });
    if (asked.status !== 'needsConfirmation') return;
    expect(await t.plan({ sql: read, analyze: true, confirmationToken: asked.token })).toMatchObject({
      status: 'done',
    });
  });

  it('ANALYZE of a SELECT on a relaxed connection runs without asking', async () => {
    const t = await setup();
    const { read } = await items(t);
    configure(t, { environment: 'development', safeMode: 'default' });
    expect((await t.plan({ sql: read, analyze: true })).status).toBe('done');
  });

  it('refuses two statements, and counts a dollar-quoted ; as part of one', async () => {
    const t = await setup();
    const mark = t.console().length;
    await expect(t.plan({ sql: 'SELECT 1; SELECT 2' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'oneStatement' },
    });
    expect(t.console()).toHaveLength(mark);
    // One statement, so it reaches the driver, which can't parse it.
    await expect(t.plan({ sql: 'SELECT $$a;b$$' })).rejects.toMatchObject({ code: 'QUERY_ERROR' });
  });

  it('UNSUPPORTED without explainPlan, or without explainAnalyze for ANALYZE', async () => {
    const none = await setup({ descriptor: withFeatures() });
    await expect(none.plan({ sql: 'SELECT 1' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    const planOnly = await setup({ descriptor: withFeatures('explainPlan') });
    expect((await planOnly.plan({ sql: 'SELECT 1' })).status).toBe('done');
    const mark = planOnly.console().length;
    await expect(planOnly.plan({ sql: 'SELECT 1', analyze: true })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    expect(planOnly.console()).toHaveLength(mark);
  });
});

describe('ANALYZE rolls back', () => {
  it('in a BEGIN … ROLLBACK of its own when the tab has no transaction', async () => {
    const t = await setup();
    const { insert } = await items(t);
    const mark = t.console('editor').length;
    await t.done({ sql: insert, analyze: true });
    expect(rowsOf(t)).toBe(3);
    const sql = t
      .console('editor')
      .slice(mark)
      .map((entry) => entry.sql);
    expect(sql[0]).toBe('BEGIN');
    expect(sql.at(-1)).toBe('ROLLBACK');
    const session = await t.internals.connections.session('conn-1', 'tab:t1');
    expect(session.state().transaction).toBe('idle');
  });

  it('refuses inside a failed transaction, and sends nothing', async () => {
    const t = await setup();
    const { insert } = await items(t);
    await t.runToEnd('BEGIN');
    // A syntax error inside the transaction fails it.
    await t.runToEnd('SELECT broken');
    const session = await t.internals.connections.session('conn-1', 'tab:t1');
    expect(session.state().transaction).toBe('failed');
    const before = t.console().length;
    await expect(t.plan({ sql: insert, analyze: true })).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      message: "Roll back the tab's transaction first",
    });
    expect(t.console()).toHaveLength(before);
  });

  it('inside the tab’s transaction, to a savepoint: the earlier insert stays, the transaction stays open', async () => {
    const t = await sqlite(analyzingSqlite);
    await t.runToEnd('BEGIN');
    await t.runToEnd("INSERT INTO items (label) VALUES ('earlier')");
    await t.done({ sql: "INSERT INTO items (label) VALUES ('analyzed')", analyze: true });

    expect(await tabState(t)).toBe('active');
    expect(await labels(t)).toEqual(['earlier']);
    const sql = t.console('editor').map((entry) => entry.sql);
    expect(sql).toEqual(
      expect.arrayContaining([
        'SAVEPOINT suite_explain',
        'ROLLBACK TO SAVEPOINT suite_explain',
        'RELEASE SAVEPOINT suite_explain',
      ]),
    );
    // The tab's own BEGIN, and none of the explain's.
    expect(sql.filter((statement) => statement === 'BEGIN')).toHaveLength(1);
  });

  it('a cancel that lands while BEGIN runs still rolls back the transaction BEGIN opened', async () => {
    // The server ran BEGIN, but the driver answered CANCELLED (review of #182, item 2).
    let armed = true;
    const t = await sqlite(
      hooked(analyzingSqlite, (sql, phase) => {
        if (phase === 'after' && sql === 'BEGIN' && armed) {
          armed = false;
          throw suiteError('CANCELLED', 'Cancelled');
        }
      }),
    );
    await expect(
      t.plan({ sql: "INSERT INTO items (label) VALUES ('analyzed')", analyze: true }),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(await tabState(t)).toBe('idle');
    expect(
      t
        .console('editor')
        .map((entry) => entry.sql)
        .at(-1),
    ).toBe('ROLLBACK');
  });

  it("a cancel that comes while the savepoint is undone stays off the server, so the tab's transaction lives", async () => {
    // Review of #182, item 3: a server cancel then would fail the user's own transaction (SQLite's ends it).
    const controller = new AbortController();
    const cancel = vi.fn<NonNullable<DriverDescriptor['cancel']>>();
    const base = hooked(analyzingSqlite, (sql, phase) => {
      if (phase === 'before' && sql === 'ROLLBACK TO SAVEPOINT suite_explain') controller.abort();
    });
    cancel.mockImplementation((...args) => base.cancel(...args));
    const t = await sqlite({ ...base, cancel });
    await t.runToEnd('BEGIN');
    await t.runToEnd("INSERT INTO items (label) VALUES ('earlier')");
    await t.plan({ sql: "INSERT INTO items (label) VALUES ('analyzed')", analyze: true }, controller.signal);
    expect(cancel).not.toHaveBeenCalled();
    expect(await tabState(t)).toBe('active');
    expect(await labels(t)).toEqual(['earlier']);
  });

  it('when cancelled: on the server, and the rollback still runs', async () => {
    const cancel = vi.fn<NonNullable<DriverDescriptor['cancel']>>();
    const t = await setup({
      descriptor: (fake) => {
        cancel.mockImplementation((...args) => fake.descriptor.cancel(...args));
        return { ...fake.descriptor, cancel };
      },
    });
    const controller = new AbortController();
    const planned = t.plan({ sql: fakeSql.sleep(5), analyze: true }, controller.signal);
    setTimeout(() => controller.abort(), 100);
    await expect(planned).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(
      t
        .console('editor')
        .map((entry) => entry.sql)
        .at(-1),
    ).toBe('ROLLBACK');
    expect((await t.plan({ sql: 'SELECT 1', analyze: true })).status).toBe('done');
  });

  it('when the statement times out, and the rollback still runs', async () => {
    const t = await setup();
    t.store.settings.set('query.statementTimeoutSeconds', 1);
    await expect(t.plan({ sql: fakeSql.sleep(5), analyze: true })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect(
      t
        .console('editor')
        .map((entry) => entry.sql)
        .at(-1),
    ).toBe('ROLLBACK');
  });
});

describe('the plan', () => {
  it('carries relation refs on the connection and its database, and the highlights from their sizes', async () => {
    const t = await setup();
    const { read } = await items(t, 12_000);
    const plan = await t.done({ sql: read });
    const scan = plan.root.children.find((node) => node.fullScan === true);
    expect(scan?.relation).toMatchObject({ connectionId: 'conn-1', database: 'postgres', name: 'items' });
    expect(plan.highlights).toEqual([{ nodeId: scan?.id, kind: 'seqScanLarge', ratio: null }]);
  });

  it('console entries carry origin editor; ANALYZE is in history, a plan-only explain isn’t', async () => {
    const t = await setup();
    const { read } = await items(t);
    const before = t.store.history.search({ limit: 50 }).length;
    const entries = t.console().length;
    await t.done({ sql: read });
    expect(t.store.history.search({ limit: 50 })).toHaveLength(before);
    await t.done({ sql: read, analyze: true });
    const [latest] = t.store.history.search({ limit: 50 });
    expect(latest).toMatchObject({ connectionId: 'conn-1', origin: 'editor', status: 'ok' });
    expect(t.store.history.search({ limit: 50 })).toHaveLength(before + 1);
    // On the tab's session; the relation sizes are the app's own catalog reads, on `meta`.
    const tab = t
      .console()
      .slice(entries)
      .filter((entry) => entry.sessionKey === 'tab:t1');
    expect(tab.length).toBeGreaterThan(0);
    expect(new Set(tab.map((entry) => entry.origin))).toEqual(new Set(['editor']));
  });

  it('a driver plan that fails the schema is INTERNAL, without plan text', async () => {
    const t = await setup({
      descriptor: (fake) => ({
        ...fake.descriptor,
        explainPlan: async (session, sql, opts) => {
          const plan = await fake.descriptor.explainPlan!(session, sql, opts);
          return { ...plan, root: { ...plan.root, estimatedRows: -1, detail: 'secret plan text' } };
        },
      }),
    });
    const failure = await t.plan({ sql: 'SELECT 1' }).catch((error: unknown) => error);
    expect(failure).toMatchObject({
      code: 'INTERNAL',
      message: "The driver returned a plan the app can't read",
    });
    expect(JSON.stringify(failure)).not.toContain('secret');
  });
});

/** SQLite, as if it had ANALYZE: the statement runs, then SQLite plans it. */
const analyzingSqlite: DriverDescriptor = {
  ...sqliteDescriptor,
  capabilitiesFor: (server) => ({
    ...sqliteDescriptor.capabilitiesFor(server),
    features: ['explainPlan', 'explainAnalyze'],
  }),
  explainPlan: async (session, sql, opts) => {
    if (opts.analyze)
      await session.execute(sql, {
        signal: opts.signal,
        batchSize: 100,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      });
    const plan = await sqliteDescriptor.explainPlan!(session, sql, { ...opts, analyze: false });
    return { ...plan, analyzed: opts.analyze };
  },
};
