import type { ProjectFile } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { refuseFileStatements } from '../src/runtime/safety';
import { ids, open, record, setup, until } from './helpers';

// query.run (spec 02 §5.10, 01 §4.2) and the mock's magic comments (spec 03 §13).

let core: CoreClient;
let close: () => void;
beforeEach(async () => {
  ({ core, close } = setup());
  await open(core, ids.localSqlite);
  await open(core, ids.prodEu);
});
afterEach(() => close());

const QUERY_EVENTS = [
  'query.statementStarted',
  'query.resultOpened',
  'query.resultProgress',
  'query.statementFinished',
  'query.runFinished',
] as const;

async function run(
  sql: string,
  extra: {
    connectionId?: string;
    sqlOffset?: number;
    options?: { stopOnError?: boolean };
    confirmationToken?: string;
  } = {},
) {
  const events = record(core, [...QUERY_EVENTS]);
  const started = await core.query.run({
    connectionId: extra.connectionId ?? ids.localSqlite,
    sessionKey: 'tab:q',
    sql,
    sqlOffset: extra.sqlOffset ?? 0,
    ...(extra.options ? { options: extra.options } : {}),
    ...(extra.confirmationToken ? { confirmationToken: extra.confirmationToken } : {}),
  });
  if (started.status === 'started') await until(() => events.some((e) => e.name === 'query.runFinished'));
  return { started, events };
}

describe('query.run', () => {
  it('serves SELECT … FROM a fixture table with LIMIT, emitting the full event sequence', async () => {
    const { started, events } = await run('SELECT * FROM customers LIMIT 3');
    expect(started).toMatchObject({
      status: 'started',
      statements: [{ index: 0, sql: 'SELECT * FROM customers LIMIT 3' }],
    });
    expect(events.map((e) => e.name)).toEqual([...QUERY_EVENTS]);
    const opened = events.find((e) => e.name === 'query.resultOpened')?.payload as {
      result: { resultId: string; rowCount: number };
    };
    expect(opened.result.rowCount).toBe(3);
    const { rows } = await core.results.rows({ resultId: opened.result.resultId, offset: 0, limit: 10 });
    expect(rows.map((r) => r[0])).toEqual([1, 2, 3]);
  });

  it('reports the server’s progress with mock:progress, at most 4 a second and once at the end (WP 5.5)', async () => {
    const progress = record(core, ['query.statementProgress']);
    const { started } = await run('-- mock:progress=600\nSELECT 1');
    if (started.status !== 'started') throw new Error('not started');
    const reports = progress.map(
      (e) => e.payload as { runId: string; index: number; progress: Record<string, number> },
    );
    expect(reports).toHaveLength(3);
    expect(reports.every((r) => r.runId === started.runId && r.index === 0)).toBe(true);
    expect(reports.map((r) => r.progress['readRows'])).toEqual([333333, 666667, 1000000]);
    expect(reports.at(-1)?.progress).toEqual({
      readRows: 1_000_000,
      readBytes: 8_000_000,
      totalRows: 1_000_000,
      elapsedMs: 600,
    });
  });

  it('obeys mock:rows, mock:notice and mock:delay', async () => {
    const t0 = Date.now();
    const { events } = await run(
      '-- mock:rows=25\n-- mock:notice=hello there\n-- mock:delay=60\nSELECT whatever',
    );
    expect(Date.now() - t0).toBeGreaterThanOrEqual(55);
    const finished = events.find((e) => e.name === 'query.statementFinished')?.payload as {
      notices: string[];
      resultId: string;
    };
    expect(finished.notices).toEqual(['hello there']);
    expect((await core.results.info({ resultId: finished.resultId })).rowCount).toBe(25);
  });

  it('fails a statement with mock:error and skips the rest when stopOnError', async () => {
    const { events } = await run('SELECT 1;\n-- mock:error=TIMEOUT\nSELECT 2;\nSELECT 3');
    const statuses = events
      .filter((e) => e.name === 'query.statementFinished')
      .map((e) => (e.payload as { status: string }).status);
    expect(statuses).toEqual(['ok', 'error', 'skipped']);
    expect(events.at(-1)?.payload).toMatchObject({ status: 'error' });
  });

  it('keeps going after an error when stopOnError is false', async () => {
    const { events } = await run('SELECT * FROM nope; SELECT 2', { options: { stopOnError: false } });
    const statuses = events
      .filter((e) => e.name === 'query.statementFinished')
      .map((e) => (e.payload as { status: string }).status);
    expect(statuses).toEqual(['error', 'ok']);
  });

  it('reports an unknown table like the engine, positioned in the editor', async () => {
    const sql = 'SELECT 1;\nSELECT * FROM custmers';
    const { events } = await run(sql, { sqlOffset: 100 });
    const error = events
      .filter((e) => e.name === 'query.statementFinished')
      .map((e) => (e.payload as { error: unknown }).error)[1];
    expect(error).toMatchObject({
      code: 'QUERY_ERROR',
      message: 'no such table: custmers',
      position: { offset: 100 + sql.indexOf('custmers'), line: 2, column: 15 },
    });
  });

  it('cancels a running statement and skips the rest', async () => {
    const events = record(core, ['query.statementFinished', 'query.runFinished']);
    const started = await core.query.run({
      connectionId: ids.localSqlite,
      sessionKey: 'tab:q',
      sql: 'SELECT pg_sleep(30); SELECT 1',
      sqlOffset: 0,
    });
    if (started.status !== 'started') throw new Error('expected a run');
    await new Promise((resolve) => setTimeout(resolve, 30));
    await core.query.cancel({ runId: started.runId });
    await until(() => events.some((e) => e.name === 'query.runFinished'));
    expect(events.map((e) => (e.payload as { status: string }).status)).toEqual([
      'cancelled',
      'skipped',
      'cancelled',
    ]);
  });

  it('records each statement in history and the console log', async () => {
    const console = record(core, ['console.entry']);
    await run('SELECT 1; SELECT 2');
    expect(console.map((e) => e.payload.sql)).toEqual(['SELECT 1', 'SELECT 2']);
    const history = await core.history.search({ connectionId: ids.localSqlite, limit: 5 });
    expect(history.map((h) => h.sql).sort()).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('streams a huge result in at most 10 progress steps', async () => {
    const { events } = await run('-- mock:rows=100000\nSELECT big');
    const progress = events
      .filter((e) => e.name === 'query.resultProgress')
      .map((e) => (e.payload as { rowCount: number }).rowCount);
    expect(progress.length).toBeLessThanOrEqual(10);
    expect(progress.at(-1)).toBe(100_000);
  });
});

describe('the safety gate in query.run', () => {
  it('asks to confirm writes on production, accepts the token once, and refuses it twice', async () => {
    const first = await run("UPDATE orders SET status = 'paid' WHERE id = 1", { connectionId: ids.prodEu });
    expect(first.started).toMatchObject({
      status: 'needsConfirmation',
      level: 'confirmWrites',
      environment: 'production',
      connectionName: 'prod-eu',
      requireTypedName: false,
    });
    const token = (first.started as { token: string }).token;
    const second = await run("UPDATE orders SET status = 'paid' WHERE id = 1", {
      connectionId: ids.prodEu,
      confirmationToken: token,
    });
    expect(second.started.status).toBe('started');
    await expect(
      core.query.run({
        connectionId: ids.prodEu,
        sessionKey: 'tab:q',
        sql: "UPDATE orders SET status = 'paid' WHERE id = 1",
        sqlOffset: 0,
        confirmationToken: token,
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  it('requires the typed name for destructive statements on production', async () => {
    const { started } = await run('DELETE FROM orders', { connectionId: ids.prodEu });
    expect(started).toMatchObject({ status: 'needsConfirmation', requireTypedName: true });
  });

  it('refuses a token for different statements', async () => {
    const { started } = await run('DELETE FROM orders WHERE id = 1', { connectionId: ids.prodEu });
    await expect(
      core.query.run({
        connectionId: ids.prodEu,
        sessionKey: 'tab:q',
        sql: 'DELETE FROM orders',
        sqlOffset: 0,
        confirmationToken: (started as { token: string }).token,
      }),
    ).rejects.toMatchObject({ code: 'CONFIRMATION_INVALID' });
  });

  it('rejects writes at level readOnly and lets reads through', async () => {
    const config = await core.connections.get({ id: ids.localSqlite });
    await core.connections.save({ draft: { ...config, safeMode: 'readOnly' } });
    await expect(run('INSERT INTO orders (id) VALUES (1)')).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect((await run('SELECT 1')).started.status).toBe('started');
  });

  it('refuses SQLite ATTACH and VACUUM INTO at every level, as the core does (ROB-124)', async () => {
    const config = await core.connections.get({ id: ids.localSqlite });
    for (const safeMode of ['readOnly', 'confirmWrites', 'off'] as const) {
      await core.connections.save({ draft: { ...config, safeMode } });
      for (const sql of ["ATTACH 'x' AS y", "SELECT 1; attach database 'x' as y", "VACUUM main INTO 'x'"])
        await expect(run(sql)).rejects.toMatchObject({
          code: 'UNSUPPORTED',
          message:
            "SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.",
        });
    }
    expect((await run('VACUUM')).started.status).toBe('started');
  });

  it('lets reads run on production without asking', async () => {
    expect((await run('SELECT * FROM orders LIMIT 1', { connectionId: ids.prodEu })).started.status).toBe(
      'started',
    );
  });
});

describe('team floors in the mock gate (suite principles §4.3)', () => {
  // The mock takes any folder under the OS temp folder as an empty one.
  const ROOT = '/tmp/suite-mock-floors/shop';

  /** A Project whose file gives `live` a floor, with the local SQLite connection linked to it. */
  async function withFloor(t: ReturnType<typeof setup>, safety: ProjectFile['safety']) {
    const project = await t.core.projects.create({ rootPath: ROOT });
    const file: ProjectFile = {
      version: 1,
      environments: [{ key: 'live', name: 'Live', tag: 'production' }],
      ...(safety ? { safety } : {}),
    };
    t.mock.state.projectFiles.set(ROOT, file);
    await t.core.projects.link({
      projectId: project.id,
      environmentKey: 'live',
      applet: 'database',
      kind: 'connection',
      targetId: ids.localSqlite,
    });
    return (next: ProjectFile['safety']) =>
      t.mock.state.projectFiles.set(ROOT, { ...file, ...(next ? { safety: next } : { safety: {} }) });
  }

  const runOn = (t: ReturnType<typeof setup>, sql: string, confirmationToken?: string) =>
    t.core.query.run({
      connectionId: ids.localSqlite,
      sessionKey: 'tab:f',
      sql,
      sqlOffset: 0,
      ...(confirmationToken ? { confirmationToken } : {}),
    });

  it('typed asks for the typed name and names the team; reads stay free', async () => {
    const t = setup();
    await open(t.core, ids.localSqlite);
    await withFloor(t, { live: { write: 'typed' } });
    expect(await runOn(t, "UPDATE orders SET status = 'paid' WHERE id = 1")).toMatchObject({
      status: 'needsConfirmation',
      requireTypedName: true,
      teamFloor: { projectName: 'shop', environmentKey: 'live', rung: 'typed' },
    });
    expect((await runOn(t, 'SELECT 1')).status).toBe('started');
    t.close();
  });

  it('block rejects READ_ONLY_VIOLATION naming the Project environment', async () => {
    const t = setup();
    await open(t.core, ids.localSqlite);
    await withFloor(t, { live: { write: 'block' } });
    await expect(runOn(t, "UPDATE orders SET status = 'paid' WHERE id = 1")).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      hint: 'The project file of shop blocks this in live.',
    });
    t.close();
  });

  it('refuses a token issued before the floor changed', async () => {
    const t = setup();
    await open(t.core, ids.localSqlite);
    const setFloor = await withFloor(t, { live: { write: 'confirm' } });
    const asked = await runOn(t, "UPDATE orders SET status = 'paid' WHERE id = 1");
    if (asked.status !== 'needsConfirmation') throw new Error('expected a confirmation');
    expect(asked.teamFloor).toEqual({ projectName: 'shop', environmentKey: 'live', rung: 'confirm' });
    setFloor({ live: { write: 'typed' } });
    await expect(
      runOn(t, "UPDATE orders SET status = 'paid' WHERE id = 1", asked.token),
    ).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    t.close();
  });

  it('names the Project environment whose floor set the rung', async () => {
    const t = setup();
    await open(t.core, ids.localSqlite);
    await withFloor(t, { live: { write: 'confirm' } });
    const blogRoot = '/tmp/suite-mock-floors/blog';
    const blog = await t.core.projects.create({ rootPath: blogRoot });
    t.mock.state.projectFiles.set(blogRoot, {
      version: 1,
      environments: [{ key: 'prod', name: 'Prod', tag: 'production' }],
      safety: { prod: { write: 'block' } },
    });
    await t.core.projects.link({
      projectId: blog.id,
      environmentKey: 'prod',
      applet: 'database',
      kind: 'connection',
      targetId: ids.localSqlite,
    });
    await expect(runOn(t, "UPDATE orders SET status = 'paid' WHERE id = 1")).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      hint: 'The project file of blog blocks this in prod.',
    });
    t.close();
  });
});

// WP 5.4: the mock refuses DuckDB's file and extension statements as the core does. It opens DuckDB connections only
// once the driver is registered (WP 5.4 PR 5), so this checks the refusal on its own.
describe('refuseFileStatements', () => {
  const stmt = (sql: string) => ({ sql });

  it("refuses DuckDB statements that reach files or extensions, with the core's message", () => {
    for (const sql of ['INSTALL httpfs', "COPY t TO '/tmp/x.csv'", "SELECT 1; EXPORT DATABASE '/tmp/x'"])
      expect(() => refuseFileStatements('duckdb', [stmt(sql)])).toThrow(
        expect.objectContaining({
          code: 'UNSUPPORTED',
          message:
            "DuckDB ATTACH, COPY, EXPORT, IMPORT, INSTALL and LOAD aren't allowed: they reach files or extensions outside the connection.",
        }),
      );
  });

  it("keeps SQLite's refusal, and leaves other engines alone", () => {
    expect(() => refuseFileStatements('sqlite', [stmt("ATTACH 'x' AS y")])).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED' }),
    );
    expect(() => refuseFileStatements('postgres', [stmt("COPY t TO '/tmp/x.csv'")])).not.toThrow();
    expect(() => refuseFileStatements('duckdb', [stmt('SELECT 1')])).not.toThrow();
  });
});
