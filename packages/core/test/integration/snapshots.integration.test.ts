import { existsSync } from 'node:fs';

import { afterEach, describe, expect, it, type TestContext } from 'vitest';

import { runtimeInternals } from '#core/runtime/internals';
import { snapshotDatabaseName } from '#core/snapshots/names';
import { snapshotsOf } from '#core/snapshots/service';
import { toolStatuses } from '#core/transfer/tools/status';
import { windowA } from '../runtime/fakes';
import { server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// Capture and snapshot design §10.1, §11 and §18 (WP 13.19a), against the Docker test databases (`pnpm test:env:up`):
// a snapshot per engine and its restore into a new database with the same rows; on Postgres, the template path while
// nothing else uses the source and pg_dump while something does; removing a template snapshot drops its server copy;
// and the sweep drops the copy a crash left mid-snapshot. Dump cases skip without their tools. Run by the dev run.

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup().catch(() => undefined);
});

const SETUP: Record<Server['engine'], string[]> = {
  postgres: [
    'CREATE TABLE customers (id integer PRIMARY KEY, name text NOT NULL)',
    "INSERT INTO customers SELECT g, 'Customer ' || g FROM generate_series(1, 500) g",
  ],
  mysql: [
    'CREATE TABLE customers (id int PRIMARY KEY, name varchar(100) NOT NULL)',
    "INSERT INTO customers VALUES (1, 'Customer 1'), (2, 'Customer 2'), (3, 'Customer 3')",
  ],
  mariadb: [
    'CREATE TABLE customers (id int PRIMARY KEY, name varchar(100) NOT NULL)',
    "INSERT INTO customers VALUES (1, 'Customer 1'), (2, 'Customer 2'), (3, 'Customer 3')",
  ],
};
const COUNT: Record<Server['engine'], number> = { postgres: 500, mysql: 3, mariadb: 3 };

const quoted = (engine: Server['engine'], name: string) =>
  engine === 'postgres' ? `"${name}"` : `\`${name}\``;

async function setUp(target: Server, ctx: TestContext, dumps: boolean) {
  const t = await liveTransfer(target);
  cleanups.push(t.cleanup);
  if (dumps) {
    const tools = await toolStatuses(t.services, 'db', { windowId: null });
    const needed = target.engine === 'postgres' ? ['pg_dump', 'pg_restore'] : [];
    const missing = needed.filter(
      (name) => !tools.some((s) => s.name === name && s.path !== null && s.compatible !== false),
    );
    if (target.engine !== 'postgres' && !tools.some((s) => s.path !== null && s.compatible !== false))
      ctx.skip('no dump and restore tools for this server');
    if (missing.length > 0) ctx.skip(`tools unavailable: ${missing.join(', ')}`);
  }
  await t.sql(...SETUP[target.engine]);
  const service = snapshotsOf(t.services);
  /** Plans and applies through the service, as the handlers do; the job's end. */
  const run = async (action: Parameters<typeof service.plan>[0]) => {
    const plan = await service.plan(action, windowA);
    const { jobId } = await service.apply(
      { planId: plan.planId, ...(plan.confirmation ? { confirmationToken: plan.confirmation.token } : {}) },
      windowA,
    );
    return { plan, finished: await t.finished(jobId, 600_000) };
  };
  const connections = runtimeInternals(t.services).connections;
  /** One query on a connection's own session, rows back. */
  const query = async (connectionId: string, sql: string): Promise<unknown[][]> => {
    const session = await connections.session(connectionId, 'tab:check');
    const out: unknown[][] = [];
    await session.execute(sql, {
      origin: 'editor',
      signal: new AbortController().signal,
      batchSize: 1000,
      onColumns: () => undefined,
      onRows: (batch) => {
        out.push(...batch);
        return Promise.resolve();
      },
    });
    return out;
  };
  /** Rows of `customers` in database `name`, through a connection of its own to it. */
  const count = async (name: string) => {
    const admin = t.store.connections.get('admin')!;
    t.store.connections.save({ ...admin, id: 'restored', name: 'restored', database: name });
    t.store.secrets.copy('admin', 'restored');
    await t.services.connections.open('restored', windowA);
    try {
      const [row] = await query('restored', 'SELECT count(*) FROM customers');
      return Number(row?.[0]);
    } finally {
      await t.services.connections.close('restored', windowA);
    }
  };
  const dropLater = (name: string) =>
    cleanups.push(async () => {
      await query(
        'admin',
        target.engine === 'postgres'
          ? `DROP DATABASE IF EXISTS ${quoted(target.engine, name)} WITH (FORCE)`
          : `DROP DATABASE IF EXISTS ${quoted(target.engine, name)}`,
      );
    });
  return { t, service, run, count, query, dropLater };
}

describe.each([server('pg18'), server('mysql84'), server('mariadb118')])('snapshots on $label', (target) => {
  it('takes a snapshot, restores it into a new database with the same rows, and removes it', async (ctx) => {
    const { t, service, run, count, query, dropLater } = await setUp(
      target,
      ctx,
      target.engine !== 'postgres',
    );
    // Nothing of {brand}'s on the source: the template path, from the admin connection's server.
    await t.services.connections.close('db', windowA);
    const created = await run({ action: 'create', connectionId: 'admin', database: t.database });
    expect(created.finished).toMatchObject({ status: 'ok', error: null });
    const [snapshot] = service.list({ connectionId: 'admin' });
    expect(snapshot).toMatchObject({
      engine: target.engine,
      database: t.database,
      method: target.engine === 'postgres' ? 'template' : 'dump',
    });
    if (snapshot!.method === 'template') dropLater(snapshotDatabaseName(t.database, snapshot!.id));

    const restored = `${t.database}_r`;
    dropLater(restored);
    const restore = await run({
      action: 'restore',
      snapshotId: snapshot!.id,
      into: { connectionId: 'admin', database: restored },
    });
    expect(restore.plan.target).toMatchObject({ database: restored, replaced: false });
    expect(restore.finished).toMatchObject({ status: 'ok', error: null });
    expect(await count(restored)).toBe(COUNT[target.engine]);

    const removed = await run({ action: 'remove', snapshotId: snapshot!.id });
    expect(removed.finished).toMatchObject({ status: 'ok' });
    expect(service.list({ connectionId: 'admin' })).toEqual([]);
    if (snapshot!.method === 'template') {
      const [left] = await query(
        'admin',
        `SELECT count(*) FROM pg_database WHERE datname = '${snapshotDatabaseName(t.database, snapshot!.id)}'`,
      );
      expect(Number(left?.[0])).toBe(0);
    }
  });

  it.runIf(target.engine === 'postgres')(
    'dumps with pg_dump while another session uses the source, saying why',
    async (ctx) => {
      const { t, service, run } = await setUp(target, ctx, true);
      // `db` stays open on the source database: the template path would be refused.
      const plan = await service.plan(
        { action: 'create', connectionId: 'admin', database: t.database },
        windowA,
      );
      expect(plan.warnings).toContain('otherSessions');
      expect(plan.steps[0]?.argv?.[0]).toBe('pg_dump');
      const created = await run({ action: 'create', connectionId: 'admin', database: t.database });
      expect(created.finished).toMatchObject({ status: 'ok', error: null });
      const [snapshot] = service.list({ connectionId: 'admin' });
      expect(snapshot?.method).toBe('dump');
      const row = t.services.store.snapshots.get(snapshot!.id)!;
      expect(existsSync(row.file!)).toBe(true);
    },
  );

  it.runIf(target.engine === 'postgres')(
    'lists the template copy a crash left as a leftover, which the remove plan drops',
    async (ctx) => {
      const { t, service, query, dropLater } = await setUp(target, ctx, false);
      const id = '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f';
      const name = snapshotDatabaseName(t.database, id);
      dropLater(name);
      // The copy a snapshot had made when the core was killed, before its record got its size.
      await t.services.connections.close('db', windowA);
      await query(
        'admin',
        `CREATE DATABASE ${quoted('postgres', name)} TEMPLATE ${quoted('postgres', t.database)}`,
      );
      t.services.store.snapshots.put({
        id,
        kind: 'restorable',
        engine: 'postgres',
        connectionId: 'admin',
        database: t.database,
        method: 'template',
        file: null,
        serverName: name,
        label: null,
        origin: 'user',
        siteId: null,
        bytes: null,
        createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
      });
      await service.sweep();
      // The sweep drops nothing: the copy is listed for the user, and goes through the normal remove plan.
      const [leftover] = service.list({ connectionId: 'admin' });
      expect(leftover).toMatchObject({ id, label: 'Left by an interrupted snapshot' });
      const plan = await service.plan({ action: 'remove', snapshotId: id }, windowA);
      const { jobId } = await service.apply(
        { planId: plan.planId, ...(plan.confirmation ? { confirmationToken: plan.confirmation.token } : {}) },
        windowA,
      );
      expect(await t.finished(jobId, 600_000)).toMatchObject({ status: 'ok' });
      expect(t.services.store.snapshots.get(id)).toBeNull();
      const [left] = await query('admin', `SELECT count(*) FROM pg_database WHERE datname = '${name}'`);
      expect(Number(left?.[0])).toBe(0);
    },
  );
});
