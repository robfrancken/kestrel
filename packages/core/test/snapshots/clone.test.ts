import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  suiteError,
  type ConnectionConfig,
  type EnvironmentTag,
  type SnapshotAction,
} from '@suite/contracts';
import { mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CoreServices, JobHandle } from '#core/services';
import type { BuildContext } from '#core/snapshots/engines';
import { clonePlan } from '#core/snapshots/masking/clone';
import { setterSql } from '#core/snapshots/masking/sql';
import { maskingDatabaseName } from '#core/snapshots/names';
import { createMemoryStore } from '#core/store/memory';
import type { SnapshotRow } from '#core/store/types';
import { runPipe, type PipeEnd } from '#core/transfer/tools/run';
import { chooseTool } from '#core/transfer/tools/status';

// Capture and snapshot design §10.2, §12 and §13.3 (WP 13.19c), on fake sessions: a masked clone streams the chosen
// tables into a staging database of its own, masks them, checks every masked column, and only then replaces the
// target (Postgres renames the staging database; MySQL and MariaDB move its tables and drop it, its marker checked
// first). Any failure before the target is touched drops the staging database; one after keeps it, named. A
// production source is refused, a non-local source is always masked, the target is local, and every statement is in
// the plan's gate, with the clone's salt and shift never in what the plan or the gate shows.

vi.mock('#core/transfer/tools/run', async (original) => ({
  ...(await original<typeof import('#core/transfer/tools/run')>()),
  runPipe: vi.fn(() => Promise.resolve()),
}));
vi.mock('#core/transfer/tools/status', async (original) => ({
  ...(await original<typeof import('#core/transfer/tools/status')>()),
  chooseTool: vi.fn((_services: unknown, _id: string, names: string[]) =>
    Promise.resolve({ name: names[0]!, path: `/usr/bin/${names[0]!}`, version: '18.0' }),
  ),
}));

const dirs: string[] = [];
beforeEach(() => {
  vi.mocked(runPipe).mockClear();
  vi.mocked(chooseTool).mockClear();
});
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const ID = '0192f3a4-7b2c-4d4e-8f90-aaaaaaaaaaaa';
const SECRETS = { salt: 'feedfacefeedfacefeedfacefeedface', shift: 17 };

/** The source's columns, as information_schema answers them. */
const SCHEMA: unknown[][] = [
  ['public', 'users', 'id', 'integer', false],
  ['public', 'users', 'email', 'character varying', false],
  ['public', 'users', 'password', 'character varying', false],
  ['public', 'users', 'notes', 'text', true],
  ['public', 'orders', 'id', 'integer', false],
  ['public', 'orders', 'total', 'numeric', false],
];

interface Options {
  engine?: 'postgres' | 'mysql';
  /** The target database is there already. */
  replacing?: boolean;
  /** Rows a masked column's check finds unmasked. */
  unmasked?: number;
  failOn?: RegExp;
  /** The marker a MySQL staging database holds. */
  marker?: string | null;
  /** Triggers the staging database has. */
  triggers?: number;
}

function fake(options: Options = {}) {
  const engine = options.engine ?? 'postgres';
  const dataDir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-clone-')));
  dirs.push(dataDir);
  const store = createMemoryStore();
  const connection = (id: string, environment: EnvironmentTag, kind: string = engine): ConnectionConfig =>
    ({
      id,
      name: id,
      engine: kind,
      environment,
      host: environment === 'local' ? '127.0.0.1' : 'db.staging.example',
      port: kind === 'postgres' ? 5432 : 3306,
      user: 'app',
      database: 'shop',
      ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
    }) as ConnectionConfig;
  for (const config of [
    connection('staging', 'staging'),
    connection('local', 'local'),
    connection('production', 'production'),
    connection('other', 'local', engine === 'postgres' ? 'mysql' : 'postgres'),
    connection('lite', 'local', 'sqlite'),
    connection('elsewhere', 'staging'),
  ])
    store.connections.save(config);
  const databases = new Set(['shop', ...(options.replacing ? ['shop_dev'] : [])]);
  const dialect =
    engine === 'postgres'
      ? postgresDescriptor.createDialect(null)
      : mysqlDescriptor.createDialect({ version: '8.4.0', versionNumber: 80400, flavor: null });
  /** Every statement run outside the plan's reads, with the connection and database its session is on. */
  const ran: { connectionId: string; database: string | null; sql: string; shown?: string }[] = [];
  /** What the console, the logs and errors got: they must never hold the clone's salt or shift. */
  const heard: string[] = [];
  // The stream, in the order of the statements: a mark for each dump run, with its sections.
  vi.mocked(runPipe).mockImplementation((source: PipeEnd) => {
    ran.push({
      connectionId: 'pipe',
      database: null,
      sql: `-- pipe ${source.args.filter((a) => a.startsWith('--section')).join(' ')}`,
    });
    return Promise.resolve();
  });
  const session = (connectionId: string, key: string, database: string | null) => ({
    dialect: () => dialect,
    execute: async (
      sql: string,
      opts: {
        onRows: (rows: unknown[][]) => Promise<void>;
        consoleEntry?: { sql: string; redact: (m: string) => string };
      },
    ) => {
      if (key.startsWith('job:snapshot-read')) {
        if (/information_schema\.columns/i.test(sql)) return opts.onRows(SCHEMA).then(() => ({}));
        const name = /(?:datname|SCHEMA_NAME) = '([^']+)'\s*$/.exec(sql)?.[1];
        return opts.onRows(name !== undefined && databases.has(name) ? [[1024, 0]] : []).then(() => ({}));
      }
      ran.push({
        connectionId,
        database,
        sql,
        ...(opts.consoleEntry ? { shown: opts.consoleEntry.sql } : {}),
      });
      // As the managed session records it: the console entry's text, and an error's message redacted.
      heard.push(opts.consoleEntry?.sql ?? sql);
      if (opts.consoleEntry) heard.push(opts.consoleEntry.redact(`error near ${sql}`));
      if (options.failOn?.test(sql)) throw suiteError('IO_ERROR', 'refused');
      if (/information_schema\.TRIGGERS/.test(sql))
        return opts.onRows([[options.triggers ?? 0]]).then(() => ({}));
      if (/^SELECT count\(\*\)/.test(sql)) await opts.onRows([[options.unmasked ?? 0]]);
      if (/__suite_masking`?\s*$/.test(sql) && sql.startsWith('SELECT'))
        await opts.onRows(options.marker === null ? [] : [[options.marker ?? ID]]);
      const created = /^CREATE DATABASE [`"]([^`"]+)[`"]$/.exec(sql)?.[1];
      const dropped = /^DROP DATABASE (?:IF EXISTS )?[`"]([^`"]+)[`"](?: WITH \(FORCE\))?$/.exec(sql)?.[1];
      const renamed = /^ALTER DATABASE "([^"]+)" RENAME TO "([^"]+)"$/.exec(sql);
      if (created) databases.add(created);
      if (dropped) databases.delete(dropped);
      if (renamed) {
        databases.delete(renamed[1]!);
        databases.add(renamed[2]!);
      }
      return {};
    },
  });
  const services = {
    store,
    paths: { dataDir, tempDir: path.join(dataDir, 'tmp'), logsDir: path.join(dataDir, 'logs') },
    logger: Object.fromEntries(
      ['warn', 'info', 'error', 'debug'].map((level) => [
        level,
        (...args: unknown[]) => void heard.push(JSON.stringify(args)),
      ]),
    ),
    safety: { check: () => Promise.resolve({ allowed: true }), confirmationFor: () => null },
    connections: {
      info: () => ({ serverVersionNumber: engine === 'postgres' ? 180000 : 80400 }),
      open: () => Promise.resolve(),
      session: (id: string, key: string, opts?: { database?: string | null }) =>
        Promise.resolve(session(id, key, opts?.database ?? null)),
      closeSession: () => Promise.resolve(),
      dialect: () => dialect,
      toolEndpoint: (id: string, database: string) =>
        Promise.resolve({
          host: id === 'local' ? '127.0.0.1' : 'db.staging.example',
          port: engine === 'postgres' ? 5432 : 3306,
          socketPath: null,
          user: 'app',
          password: `secret-of-${id}`,
          database,
          ssl: { mode: 'disable', caFile: null, certFile: null, keyFile: null },
        }),
      invalidate: () => undefined,
    },
  } as unknown as CoreServices;
  const ctx: BuildContext = {
    services,
    origin: { id: 'c', windowId: 'w' },
    newId: ID,
    made: 'user',
    label: null,
    siteId: null,
    secrets: SECRETS,
    busy: () => false,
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
  return { store, ran, ctx, job, databases, dialect, heard };
}

const clone = (patch: Partial<Extract<SnapshotAction, { action: 'clone' }>> = {}) =>
  ({
    action: 'clone',
    from: { connectionId: 'staging', database: 'shop', tables: ['users', 'orders'] },
    into: { connectionId: 'local', database: 'shop_dev' },
    masking: 'project',
    ...patch,
  }) as Extract<SnapshotAction, { action: 'clone' }>;

/** Links `connectionId` to a Project environment tagged `tag`, whose project file has `database`. */
function link(
  store: CoreServices['store'],
  tag: EnvironmentTag,
  connectionId: string,
  database?: unknown,
): void {
  const environments = [{ key: 'env', name: 'Env', tag }];
  const project = store.projects.insert({
    rootPath: `/projects/${tag}`,
    data: {
      name: 'shop',
      color: null,
      environments,
      detected: {},
      lastGoodFile: { version: 1, environments, ...(database === undefined ? {} : { database }) },
    },
  } as never);
  store.projectLinks.add({
    projectId: project.id,
    environmentKey: 'env',
    applet: 'database',
    kind: 'connection',
    targetId: connectionId,
  });
}

const STAGING = maskingDatabaseName('shop_dev', ID);
const index = (ran: { sql: string }[], pattern: RegExp) => ran.findIndex((r) => pattern.test(r.sql));

describe('a masked clone’s plan', () => {
  it('refuses a production source, an unmasked clone from elsewhere, a target that isn’t local', async () => {
    const { ctx, store } = fake();
    const refused = (action: Extract<SnapshotAction, { action: 'clone' }>, reason: string) =>
      expect(clonePlan(ctx, action)).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason } });
    await refused(clone({ from: { connectionId: 'production', database: 'shop' } }), 'productionSource');
    await refused(clone({ masking: 'none' }), 'maskingRequired');
    await refused(clone({ into: { connectionId: 'elsewhere', database: 'shop_dev' } }), 'targetNotLocal');
    // A link to a production environment counts, whatever the connection's own tag.
    link(store, 'production', 'staging');
    await refused(clone(), 'productionSource');
  });

  it('follows the rules in the source’s Project file', async () => {
    const { ctx, store } = fake();
    link(store, 'staging', 'staging', { masking: { columns: { notes: 'text' } } });
    const built = await clonePlan(ctx, clone());
    expect(built.plan.masking).toContainEqual({
      table: 'users',
      column: 'notes',
      fn: 'text',
      reason: 'rule',
    });
    expect(built.plan.checkByHand).toEqual([]);
  });

  it('refuses another engine, SQLite, one of {brand}’s own names and a table the source hasn’t', async () => {
    const { ctx } = fake();
    await expect(
      clonePlan(ctx, clone({ into: { connectionId: 'other', database: 'shop_dev' } })),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      clonePlan(
        ctx,
        clone({
          from: { connectionId: 'lite', database: 'main' },
          into: { connectionId: 'lite', database: 'x' },
          masking: 'none',
        }),
      ),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    await expect(
      clonePlan(ctx, clone({ into: { connectionId: 'local', database: 'shop__snap_1a2b3c4d5e6f' } })),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      clonePlan(
        ctx,
        clone({ from: { connectionId: 'staging', database: 'shop', tables: ['users', 'ghosts'] } }),
      ),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('shows the masking, every statement in the gate, and never the salt, the shift or a password', async () => {
    const { ctx } = fake({ replacing: true });
    const built = await clonePlan(ctx, clone());
    expect(built.plan.target).toMatchObject({ database: 'shop_dev', replaced: true, environment: 'local' });
    expect(built.plan.masking).toEqual([
      { table: 'users', column: 'email', fn: 'email', reason: 'name' },
      { table: 'users', column: 'password', fn: 'text', reason: 'secret' },
    ]);
    expect(built.plan.checkByHand).toEqual([{ table: 'users', column: 'notes' }]);
    expect(built.approval).toMatchObject({ riskClass: 'destructive', atLeast: 'typed' });
    const sqls = built.plan.steps.flatMap((step) => (step.sql === null ? [] : [step.sql]));
    expect(built.gate?.statements.map((s) => s.sql)).toEqual(sqls);
    const shown = JSON.stringify({ plan: built.plan, gate: built.gate });
    expect(shown).not.toContain(SECRETS.salt);
    expect(shown).not.toMatch(/'17'|\b17 DAY/);
    expect(shown).not.toContain('secret-of-');
    expect(built.plan.steps.some((step) => step.argv?.[0] === 'pg_dump')).toBe(true);
    // A new database from a staging source asks to confirm, naming it.
    const fresh = await clonePlan(fake().ctx, clone());
    expect(fresh.approval).toMatchObject({ riskClass: 'write', atLeast: 'confirm' });
  });

  it('is the same plan when built again with the clone’s secrets', async () => {
    const { ctx } = fake();
    const [a, b] = [await clonePlan(ctx, clone()), await clonePlan(ctx, clone())];
    expect(b.plan).toEqual(a.plan);
    expect(b.gate).toEqual(a.gate);
  });
});

describe('a masked clone on Postgres', () => {
  it('streams into staging, masks, checks, and only then replaces the target by renaming', async () => {
    const { ctx, job, ran, store, databases } = fake({ replacing: true });
    const built = await clonePlan(ctx, clone());
    await built.run(job);
    const create = index(ran, new RegExp(`^CREATE DATABASE "${STAGING}"$`));
    const setter = index(ran, /set_config\('suite\.masking_salt'/);
    const update = index(ran, /^UPDATE "public"\."users" SET/);
    const check = index(ran, /^SELECT count\(\*\) FROM "public"\."users"/);
    const drop = index(ran, /^DROP DATABASE "shop_dev"$/);
    const rename = index(ran, new RegExp(`^ALTER DATABASE "${STAGING}" RENAME TO "shop_dev"$`));
    expect([create, setter, update, check, drop, rename].every((n) => n >= 0)).toBe(true);
    expect(create < setter && setter < update && update < check && check < drop && drop < rename).toBe(true);
    // The salt is set where the masking runs: on the staging database's own session, and only there.
    expect(ran[setter]).toMatchObject({ database: STAGING });
    expect(ran[setter]!.sql).toContain(SECRETS.salt);
    expect(ran[update]).toMatchObject({ database: STAGING });
    expect(ran.filter((r) => r.sql.includes(SECRETS.salt))).toHaveLength(1);
    // Tables and rows streamed first; triggers, indexes and constraints only once the rows are masked and checked, so
    // no source trigger fires during masking (the review of #381).
    const data = index(ran, /^-- pipe --section=pre-data --section=data$/);
    const post = index(ran, /^-- pipe --section=post-data$/);
    expect(data).toBeGreaterThan(create);
    expect(data).toBeLessThan(setter);
    expect(post).toBeGreaterThan(check);
    expect(post).toBeLessThan(drop);
    // Streamed: pg_dump of the chosen tables into psql on the staging database, through no file.
    expect(runPipe).toHaveBeenCalledTimes(2);
    const [source, sink] = vi.mocked(runPipe).mock.calls[0]! as unknown as [PipeEnd, PipeEnd];
    expect(source.args).toEqual(
      expect.arrayContaining(['--table="public"."users"', '--table="public"."orders"']),
    );
    expect(source.args.some((arg) => arg.startsWith('--file'))).toBe(false);
    expect(sink.command).toContain('psql');
    expect(sink.args).toContain(`--dbname=dbname='${STAGING}'`);
    expect(JSON.stringify([source.args, sink.args])).not.toContain('secret-of-');
    expect(databases.has(STAGING)).toBe(false);
    expect(databases.has('shop_dev')).toBe(true);
    expect(store.snapshots.list()).toEqual([]);
  });

  it('drops the staging database and leaves the target when a masked column fails its check', async () => {
    const { ctx, job, ran, databases, store } = fake({ replacing: true, unmasked: 2 });
    const built = await clonePlan(ctx, clone());
    await expect(built.run(job)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'maskingIncomplete' },
    });
    expect(index(ran, /^DROP DATABASE "shop_dev"$/)).toBe(-1);
    expect(index(ran, new RegExp(`^DROP DATABASE IF EXISTS "${STAGING}" WITH \\(FORCE\\)$`))).toBeGreaterThan(
      -1,
    );
    expect(databases.has(STAGING)).toBe(false);
    expect(databases.has('shop_dev')).toBe(true);
    expect(store.snapshots.list()).toEqual([]);
  });

  it('drops the staging database when the stream fails or is cancelled', async () => {
    const { ctx, job, ran, databases } = fake({ replacing: true });
    vi.mocked(runPipe).mockRejectedValueOnce(suiteError('TOOL_FAILED', 'pg_dump failed'));
    const built = await clonePlan(ctx, clone());
    await expect(built.run(job)).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(index(ran, /^UPDATE /)).toBe(-1);
    expect(databases.has(STAGING)).toBe(false);
    expect(databases.has('shop_dev')).toBe(true);
  });

  it('keeps the masked staging database, named, once the target is gone and the rename fails', async () => {
    const { ctx, job, databases, store } = fake({ replacing: true, failOn: /RENAME TO/ });
    const built = await clonePlan(ctx, clone());
    await expect(built.run(job)).rejects.toThrow(STAGING);
    expect(databases.has(STAGING)).toBe(true);
    expect(store.snapshots.get(ID)).toMatchObject({ serverName: STAGING });
  });

  it('drops the copies interrupted clones left on the target’s server, inside its own gated plan', async () => {
    const { ctx, job, ran, store, databases } = fake();
    const old = '0192f3a4-7b2c-4d4e-8f90-bbbbbbbbbbbb';
    const leftover: SnapshotRow = {
      id: old,
      kind: 'restorable',
      engine: 'postgres',
      connectionId: 'local',
      database: 'shop_dev',
      method: 'template',
      file: null,
      serverName: maskingDatabaseName('shop_dev', old),
      label: null,
      origin: 'user',
      siteId: null,
      bytes: null,
      createdAt: '2026-10-27T10:00:00.000Z',
    };
    store.snapshots.put(leftover);
    databases.add(leftover.serverName!);
    const built = await clonePlan(ctx, clone());
    const drop = `DROP DATABASE IF EXISTS "${leftover.serverName}" WITH (FORCE)`;
    expect(built.gate?.statements.map((s) => s.sql)).toContain(drop);
    await built.run(job);
    expect(index(ran, new RegExp(`^${drop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))).toBeGreaterThan(-1);
    expect(store.snapshots.get(old)).toBeNull();
  });
});

describe('what a masked clone keeps to itself (the review of #381)', () => {
  it('never lets the salt or the shift into a console entry, a log line or an error', async () => {
    for (const engine of ['postgres', 'mysql'] as const) {
      const { ctx, job, ran, heard } = fake({ engine, replacing: true });
      await (await clonePlan(ctx, clone())).run(job);
      const setter = ran.find((r) => r.sql.includes(SECRETS.salt));
      expect(setter?.shown, engine).toBe(setterSql(engine, null));
      const joined = heard.join('\n');
      expect(joined).not.toContain(SECRETS.salt);
      expect(joined).not.toContain(`'${SECRETS.shift}'`);
    }
  });

  it('drops a tool’s own words from a failed stream: they can quote an unmasked value', async () => {
    const { ctx, job } = fake();
    vi.mocked(runPipe).mockRejectedValueOnce(
      suiteError('TOOL_FAILED', 'psql failed (exit code 3)', {
        detail:
          'ERROR: duplicate key value violates unique constraint "users_email_key"\nDETAIL: Key (email)=(alice@example.com)',
      }),
    );
    const failure = await (await clonePlan(ctx, clone())).run(job).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'TOOL_FAILED' });
    expect(JSON.stringify(failure)).not.toContain('alice@example.com');
  });

  it('refuses a pg_dump before the CVE-2025-8714 fix for a source that isn’t local', async () => {
    const { ctx, job, ran } = fake();
    vi.mocked(chooseTool).mockResolvedValueOnce({
      name: 'pg_dump',
      path: '/usr/bin/pg_dump',
      version: 'pg_dump (PostgreSQL) 17.5',
    });
    await expect((await clonePlan(ctx, clone())).run(job)).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    expect(ran).toEqual([]);
  });

  it('never clones into a server’s own databases', async () => {
    for (const [engine, names] of [
      ['postgres', ['postgres', 'template0', 'template1']],
      ['mysql', ['mysql', 'sys', 'information_schema', 'performance_schema']],
    ] as const) {
      const { ctx } = fake({ engine });
      for (const database of names)
        await expect(
          clonePlan(ctx, clone({ into: { connectionId: 'local', database } })),
          database,
        ).rejects.toMatchObject({
          code: 'INVALID_INPUT',
        });
    }
  });
});

describe('a masked clone on MySQL', () => {
  it('marks its staging database, moves the masked tables into the target, and drops staging by its marker', async () => {
    const { ctx, job, ran, databases } = fake({ engine: 'mysql', replacing: true });
    const built = await clonePlan(ctx, clone());
    await built.run(job);
    const marker = index(ran, new RegExp(`^CREATE TABLE \`${STAGING}\`\\.\`__suite_masking\``));
    const setter = index(ran, /^SET @suite_masking_salt/);
    const move = index(ran, /^RENAME TABLE /);
    const check = index(ran, /^SELECT clone_id FROM /);
    const dropStaging = index(ran, new RegExp(`^DROP DATABASE IF EXISTS \`${STAGING}\`$`));
    expect([marker, setter, move, check, dropStaging].every((n) => n >= 0)).toBe(true);
    expect(marker < setter && setter < move && move < check && check < dropStaging).toBe(true);
    expect(ran[move]!.sql).toBe(
      `RENAME TABLE \`${STAGING}\`.\`users\` TO \`shop_dev\`.\`users\`, \`${STAGING}\`.\`orders\` TO \`shop_dev\`.\`orders\``,
    );
    expect(databases.has(STAGING)).toBe(false);
  });

  it('copies no triggers, and leaves the target as it was when staging holds one anyway', async () => {
    const { ctx, job, ran, databases } = fake({ engine: 'mysql', replacing: true, triggers: 1 });
    const built = await clonePlan(ctx, clone());
    expect(built.plan.steps.some((step) => /triggers aren’t copied/i.test(step.title))).toBe(true);
    await expect(built.run(job)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const [source] = vi.mocked(runPipe).mock.calls[0]! as unknown as [PipeEnd];
    expect(source.args).toContain('--skip-triggers');
    expect(index(ran, /^DROP DATABASE `shop_dev`$/)).toBe(-1);
    expect(databases.has('shop_dev')).toBe(true);
  });

  it('says the target was made, not replaced, when the tables can’t move into a new one', async () => {
    const { ctx, job } = fake({ engine: 'mysql', failOn: /^RENAME TABLE/ });
    const built = await clonePlan(ctx, clone());
    const failure = (await built.run(job).catch((error: unknown) => error)) as Error;
    expect(failure.message).toContain('was made');
    expect(failure.message).not.toContain('replaced');
  });

  it('never drops a staging database whose marker names another clone', async () => {
    const { ctx, job, ran } = fake({ engine: 'mysql', unmasked: 1, marker: 'someone-else' });
    const built = await clonePlan(ctx, clone());
    await expect(built.run(job)).rejects.toMatchObject({ data: { reason: 'maskingIncomplete' } });
    expect(index(ran, /^DROP DATABASE/)).toBe(-1);
  });
});
