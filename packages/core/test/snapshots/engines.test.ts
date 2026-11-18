import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import { suiteError, type ConnectionConfig } from '@suite/contracts';
import { postgresDescriptor } from '@suite/driver-postgres';
import { afterEach, describe, expect, it } from 'vitest';

import type { CoreServices, JobHandle } from '#core/services';
import { createPlan, removePlan, restorePlan, type BuildContext } from '#core/snapshots/engines';
import { createMemoryStore } from '#core/store/memory';
import type { SnapshotRow } from '#core/store/types';

// The review of #364 (WP 13.19a), on fake sessions: a restore never drops its target before it knows it can rebuild
// it (the template on the same server and there, the dump file there, the tool and the sign-in at hand), never targets
// {brand}'s own databases, and on Postgres builds the copy under a name of its own before it drops anything; the
// template path counts only other programs' sessions and ends {brand}'s own for the job; a failed copy leaves no
// pending record; and a crash's leftover is removed with DROP DATABASE IF EXISTS.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ID = '0192f3a4-7b2c-4d4e-8f90-1a2b3c4d5e6f';
const SNAP = 'shop__snap_1a2b3c4d5e6f';

interface Server {
  /** Each database, with the sessions other programs hold on it. */
  databases: Map<string, { others: number }>;
}

/** A core with Postgres connections A and B (on different servers), whose sessions run SQL against `server`. */
function fake(options: { endpoint?: () => Promise<never>; failOn?: RegExp } = {}) {
  const dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-snapshot-engines-')));
  dirs.push(dataDir);
  const store = createMemoryStore();
  const config = (id: string): ConnectionConfig =>
    ({
      id,
      name: id,
      engine: 'postgres',
      environment: 'local',
      host: '127.0.0.1',
      port: 5432,
      user: 'postgres',
      database: 'shop',
    }) as ConnectionConfig;
  store.connections.save(config('a'));
  store.connections.save(config('b'));
  const server: Server = {
    databases: new Map([
      ['shop', { others: 0 }],
      [SNAP, { others: 0 }],
      ['main', { others: 0 }],
    ]),
  };
  const dialect = postgresDescriptor.createDialect(null);
  const ran: string[] = [];
  const session = (key: string) => ({
    dialect: () => dialect,
    execute: (sql: string, opts: { onRows: (rows: unknown[][]) => Promise<void> }) => {
      if (key.startsWith('job:snapshot-read')) {
        const name = /datname = '([^']+)'\s*$/.exec(sql)?.[1];
        const found = name === undefined ? undefined : server.databases.get(name);
        return opts.onRows(found ? [[1024, found.others]] : []).then(() => ({}));
      }
      ran.push(sql);
      if (options.failOn?.test(sql)) return Promise.reject(suiteError('IO_ERROR', 'refused'));
      // The server's databases as the statements leave them.
      const created = /^CREATE DATABASE "([^"]+)"/.exec(sql)?.[1];
      const dropped = /^DROP DATABASE (?:IF EXISTS )?"([^"]+)"$/.exec(sql)?.[1];
      const renamed = /^ALTER DATABASE "([^"]+)" RENAME TO "([^"]+)"$/.exec(sql);
      if (created !== undefined) server.databases.set(created, { others: 0 });
      if (dropped !== undefined) server.databases.delete(dropped);
      if (renamed) {
        server.databases.delete(renamed[1]!);
        server.databases.set(renamed[2]!, { others: 0 });
      }
      return Promise.resolve({});
    },
  });
  const services = {
    store,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: { warn: () => undefined, info: () => undefined, error: () => undefined, debug: () => undefined },
    safety: { check: () => Promise.resolve({ allowed: true }), confirmationFor: () => null },
    connections: {
      info: () => ({ serverVersionNumber: 180000 }),
      open: () => Promise.resolve(),
      session: (_id: string, key: string) => Promise.resolve(session(key)),
      closeSession: () => Promise.resolve(),
      dialect: () => dialect,
      toolEndpoint:
        options.endpoint ??
        (() => Promise.reject(suiteError('PROMPT_CANCELLED', 'The sign-in was cancelled'))),
      invalidate: () => undefined,
    },
  } as unknown as CoreServices;
  const ctx: BuildContext = {
    services,
    origin: { id: 'c', windowId: 'w' },
    newId: '0192f3a4-7b2c-4d4e-8f90-aaaaaaaaaaaa',
    made: 'user',
    label: null,
    siteId: null,
    created: (row) => {
      store.snapshots.put(row);
      return Promise.resolve();
    },
    removed: (row) => {
      store.snapshots.remove(row.id);
      return Promise.resolve();
    },
    retired: (row) => store.snapshots.remove(row.id),
    invalidate: () => undefined,
  };
  const job: JobHandle = { jobId: 'j1', signal: new AbortController().signal, progress: () => undefined };
  return { store, server, ran, ctx, job, dataDir };
}

const template = (patch: Partial<SnapshotRow> = {}): SnapshotRow => ({
  id: ID,
  kind: 'restorable',
  engine: 'postgres',
  connectionId: 'a',
  database: 'shop',
  method: 'template',
  file: null,
  serverName: SNAP,
  label: null,
  origin: 'user',
  siteId: null,
  bytes: 1024,
  createdAt: '2026-10-28T10:00:00.000Z',
  ...patch,
});

const drops = (ran: string[], name: string) => ran.filter((sql) => sql.startsWith(`DROP DATABASE "${name}"`));

describe('a restore never drops its target before it can rebuild it', () => {
  it('refuses a template snapshot into another connection’s server', async () => {
    const { ctx, ran } = fake();
    await expect(
      restorePlan(
        ctx,
        { action: 'restore', snapshotId: ID, into: { connectionId: 'b', database: 'main' } },
        template(),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(ran).toEqual([]);
  });

  it('refuses a template database gone outside {brand}, at plan and again in the run', async () => {
    const { ctx, ran, server, job } = fake();
    server.databases.delete(SNAP);
    const into = { connectionId: 'a', database: 'main' };
    await expect(
      restorePlan(ctx, { action: 'restore', snapshotId: ID, into }, template()),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    server.databases.set(SNAP, { others: 0 });
    const built = await restorePlan(ctx, { action: 'restore', snapshotId: ID, into }, template());
    server.databases.delete(SNAP);
    await expect(built.run(job)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(drops(ran, 'main')).toEqual([]);
  });

  it('refuses a dump whose file is gone, at plan and again in the run', async () => {
    const { ctx, ran, job, dataDir } = fake();
    const file = path.join(dataDir, `${ID}.dump`);
    const dump = template({ method: 'dump', serverName: null, file });
    const into = { connectionId: 'a', database: 'main' };
    await expect(restorePlan(ctx, { action: 'restore', snapshotId: ID, into }, dump)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    writeFileSync(file, 'PGDMP');
    const built = await restorePlan(ctx, { action: 'restore', snapshotId: ID, into }, dump);
    rmSync(file);
    await expect(built.run(job)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(drops(ran, 'main')).toEqual([]);
  });

  it('keeps the target when the sign-in is cancelled or the tool is missing', async () => {
    const { ctx, ran, job, dataDir } = fake();
    const file = path.join(dataDir, `${ID}.dump`);
    writeFileSync(file, 'PGDMP');
    const built = await restorePlan(
      ctx,
      { action: 'restore', snapshotId: ID, into: { connectionId: 'a', database: 'main' } },
      template({ method: 'dump', serverName: null, file }),
    );
    await expect(built.run(job)).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    expect(drops(ran, 'main')).toEqual([]);
  });

  it('builds a template copy under a name of its own, then drops the target and renames the copy', async () => {
    const { ctx, ran, job } = fake();
    const built = await restorePlan(
      ctx,
      { action: 'restore', snapshotId: ID, into: { connectionId: 'a', database: 'main' } },
      template(),
    );
    expect(built.plan.target).toMatchObject({ replaced: true });
    await built.run(job);
    const create = ran.findIndex((sql) =>
      /^CREATE DATABASE "main__restore_[0-9a-f]{12}" TEMPLATE "shop__snap_1a2b3c4d5e6f"$/.test(sql),
    );
    const drop = ran.findIndex((sql) => sql === 'DROP DATABASE "main"');
    const rename = ran.findIndex((sql) =>
      /^ALTER DATABASE "main__restore_[0-9a-f]{12}" RENAME TO "main"$/.test(sql),
    );
    expect(create).toBeGreaterThanOrEqual(0);
    expect(drop).toBeGreaterThan(create);
    expect(rename).toBeGreaterThan(drop);
  });

  it('drops the copy when it fails before the target goes, and keeps it, named, once the target is gone', async () => {
    const early = fake({ failOn: /TEMPLATE/ });
    const into = { connectionId: 'a', database: 'main' };
    const first = await restorePlan(early.ctx, { action: 'restore', snapshotId: ID, into }, template());
    await expect(first.run(early.job)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(early.server.databases.has('main')).toBe(true);

    const late = fake({ failOn: /RENAME/ });
    const second = await restorePlan(late.ctx, { action: 'restore', snapshotId: ID, into }, template());
    await expect(second.run(late.job)).rejects.toThrow(/main__restore_[0-9a-f]{12}/);
    const copy = [...late.server.databases.keys()].find((name) => name.startsWith('main__restore_'));
    expect(copy).toBeDefined();
    expect(late.ran.filter((sql) => sql.startsWith('DROP DATABASE IF EXISTS "main__restore_'))).toEqual([]);
  });

  it('never targets one of {brand}’s own databases', async () => {
    const { ctx } = fake();
    for (const database of [
      SNAP,
      'shop__masking_1a2b3c4d5e6f',
      'main__restore_1a2b3c4d5e6f',
      // A server's own (the review of #381).
      'postgres',
      'template1',
    ])
      await expect(
        restorePlan(
          ctx,
          { action: 'restore', snapshotId: ID, into: { connectionId: 'a', database } },
          template(),
        ),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('the template path', () => {
  it('counts only other programs’ sessions, and ends {brand}’s own on the source for the job', async () => {
    const { ctx, ran, job, store } = fake();
    const built = await createPlan(ctx, { action: 'create', connectionId: 'a', database: 'shop' });
    expect(built.plan.warnings).toEqual([]);
    const sqls = built.plan.steps.map((step) => step.sql);
    expect(sqls[0]).toContain('pg_terminate_backend');
    expect(sqls[0]).toContain(`application_name = '${brand.name}'`);
    expect(sqls[1]).toMatch(/^CREATE DATABASE "shop__snap_[0-9a-f]{12}" TEMPLATE "shop"$/);
    await built.run(job);
    expect(ran).toEqual(sqls);
    expect(store.snapshots.get(ctx.newId)).toMatchObject({ method: 'template', bytes: 1024 });
  });

  it('takes pg_dump while another program uses the source', async () => {
    const { ctx, server } = fake();
    server.databases.set('shop', { others: 1 });
    const built = await createPlan(ctx, { action: 'create', connectionId: 'a', database: 'shop' });
    expect(built.plan.warnings).toEqual(['otherSessions']);
    expect(built.plan.steps[0]?.argv?.[0]).toBe('pg_dump');
  });

  it('leaves no pending record when the copy fails', async () => {
    const { ctx, job, store } = fake({ failOn: /TEMPLATE/ });
    const built = await createPlan(ctx, { action: 'create', connectionId: 'a', database: 'shop' });
    await expect(built.run(job)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(store.snapshots.get(ctx.newId)).toBeNull();
  });

  it('removes a crash’s leftover with DROP DATABASE IF EXISTS', async () => {
    const { ctx, ran, job, store } = fake();
    const leftover = template({ bytes: null });
    store.snapshots.put(leftover);
    const built = await removePlan(ctx, { action: 'remove', snapshotId: ID }, leftover);
    expect(built.plan.steps.map((step) => step.sql)).toEqual([`DROP DATABASE IF EXISTS "${SNAP}"`]);
    await built.run(job);
    expect(ran).toEqual([`DROP DATABASE IF EXISTS "${SNAP}"`]);
    expect(store.snapshots.get(ID)).toBeNull();
  });
});
