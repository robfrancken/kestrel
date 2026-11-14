import type { SchemaDiff } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { applySchemaDiff, scriptDiff } from '#core/diff';
import { prologue } from '#core/diff/apply';
import { column, ddl } from '../schema/setup';
import { nonTransactional, setupScopes, type ScopesSetup } from './fake-scopes';

// diff.apply (WP 5.12 §2.5, Task 5.1) on two schemas of one FakeDriver connection: exactly diff.script's statements,
// through the gate with origin `structure`, on the diff's own session, after a check that the target hasn't changed.

/** The table items: the fake writes its view's schema into the statement's trailer, so views stay out of these. */
const tables = (diff: SchemaDiff) => diff.items.filter((i) => i.kind !== 'view').map((i) => i.id);

const sessionOf = (diff: SchemaDiff) => `job:diff:${diff.diffId}`;

/** Fails the second ALTER or CREATE the fake runs. */
const failSecond = (setup: ScopesSetup) => {
  let seen = 0;
  setup.fake.server.failures.execute = (sql) =>
    /^(ALTER|CREATE)/.test(sql) && ++seen === 2
      ? { code: 'QUERY_ERROR', message: 'boom', retryable: false }
      : null;
};

const columnsOf = async (setup: ScopesSetup, table: string) =>
  (await setup.load('public')).tables.find((t) => t.ref.name === table)?.columns.map((c) => c.name);

describe('diff.apply', () => {
  it("runs exactly diff.script's statements in one transaction, on the diff's own session, with origin structure", async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    const selection = tables(diff);
    const { statements } = await scriptDiff(setup.services, { diffId: diff.diffId, selection });
    await expect(applySchemaDiff(setup.services, { diffId: diff.diffId, selection })).resolves.toEqual({
      status: 'done',
      executed: statements.length,
    });
    const ran = setup.consoleEntries({ sessionKey: sessionOf(diff), origin: 'structure' });
    expect(ran.map((e) => e.sql)).toEqual(['BEGIN', ...statements, 'COMMIT']);
    expect(await columnsOf(setup, 'people')).toEqual(['id', 'name', 'email', 'phone']);
    expect((await setup.load('public')).tables.map((t) => t.ref.name).sort()).toEqual(['audit', 'people']);
  });

  it('closes its session, drops the caches and announces schema.invalidated', async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    await applySchemaDiff(setup.services, { diffId: diff.diffId, selection: tables(diff) });
    expect(setup.internals.connections.ready('conn-1').findSession(sessionOf(diff) as never)).toBeNull();
    expect(setup.invalidations().at(-1)).toEqual({
      connectionId: 'conn-1',
      database: setup.database,
      schema: 'public',
      ref: null,
    });
  });

  it('rolls a transactional script back when a statement fails, and reports that none stayed', async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    failSecond(setup);
    await expect(
      applySchemaDiff(setup.services, { diffId: diff.diffId, selection: tables(diff) }),
    ).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: { executedStatements: 0 },
    });
    setup.fake.server.failures.execute = null;
    expect(setup.consoleEntries({ sessionKey: sessionOf(diff) }).at(-1)?.sql).toBe('ROLLBACK');
    expect(await columnsOf(setup, 'people')).toEqual(['id', 'name', 'email']);
    expect(setup.invalidations().length).toBeGreaterThan(0);
  });

  it('without transactional DDL reports how many statements stayed applied', async () => {
    const setup = await setupScopes({ descriptor: nonTransactional });
    const diff = await setup.compare();
    failSecond(setup);
    await expect(
      applySchemaDiff(setup.services, { diffId: diff.diffId, selection: tables(diff) }),
    ).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      data: { executedStatements: 1 },
    });
    setup.fake.server.failures.execute = null;
    expect(setup.consoleEntries({ sessionKey: sessionOf(diff) }).map((e) => e.sql)).not.toContain('BEGIN');
  });

  it('refuses with targetChanged when the target changed since the compare, and runs nothing', async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    await setup.behindTheBack(
      ...ddl({
        kind: 'alterTable',
        ref: { connectionId: '', database: null, schema: 'public', name: 'people', kind: 'table' },
        changes: [{ kind: 'addColumn', column: column('nickname') }],
      }),
    );
    await expect(
      applySchemaDiff(setup.services, { diffId: diff.diffId, selection: tables(diff) }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'targetChanged' },
    });
    expect(setup.consoleEntries({ origin: 'structure' })).toEqual([]);
    expect(await columnsOf(setup, 'people')).toEqual(['id', 'name', 'email', 'nickname']);
  });

  it('ignores a change to a target object the selection never touches', async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    const audit = diff.items.filter((i) => i.name === 'audit').map((i) => i.id);
    await setup.behindTheBack(
      ...ddl({
        kind: 'alterTable',
        ref: { connectionId: '', database: null, schema: 'public', name: 'people', kind: 'table' },
        changes: [{ kind: 'addColumn', column: column('nickname') }],
      }),
    );
    await expect(applySchemaDiff(setup.services, { diffId: diff.diffId, selection: audit })).resolves.toEqual(
      {
        status: 'done',
        executed: 1,
      },
    );
  });

  it('refuses a second apply of the same diff while the first is running', async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    setup.fake.server.options.latencyMs = 20;
    const apply = () => applySchemaDiff(setup.services, { diffId: diff.diffId, selection: tables(diff) });
    const [first, second] = await Promise.allSettled([apply(), apply()]);
    expect(first).toMatchObject({ status: 'fulfilled', value: { status: 'done' } });
    expect(second).toMatchObject({
      status: 'rejected',
      reason: { code: 'INVALID_INPUT', message: expect.stringMatching(/being applied/) as unknown },
    });
  });

  it('stops when the request is cancelled, and rolls back what ran', async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    const controller = new AbortController();
    setup.fake.server.failures.execute = (sql) => {
      if (sql.startsWith('ALTER')) controller.abort();
      return null;
    };
    await expect(
      applySchemaDiff(setup.services, { diffId: diff.diffId, selection: tables(diff) }, controller.signal),
    ).rejects.toMatchObject({ code: 'CANCELLED', data: { executedStatements: 0 } });
    setup.fake.server.failures.execute = null;
    expect(await columnsOf(setup, 'people')).toEqual(['id', 'name', 'email']);
    expect((await setup.load('public')).tables.map((t) => t.ref.name)).toEqual(['people']);
  });

  it('waits for locks at most a while on Postgres, and nowhere sets it elsewhere', () => {
    expect(prologue('postgres')).toEqual(["SET LOCAL lock_timeout = '10s'"]);
    for (const family of ['mysql', 'sqlite', 'generic'] as const) expect(prologue(family)).toEqual([]);
  });

  it('refuses an unknown item and a diff it no longer holds', async () => {
    const setup = await setupScopes();
    const diff = await setup.compare();
    await expect(
      applySchemaDiff(setup.services, { diffId: diff.diffId, selection: ['i99'] }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unknownDiffItem' },
    });
    await expect(
      applySchemaDiff(setup.services, { diffId: crypto.randomUUID(), selection: ['i1'] }),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'diffExpired' },
    });
  });
});
