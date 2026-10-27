import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { brand } from '@suite/brand';
import {
  suiteError,
  type ApprovalRequest,
  type BackupOptions,
  type ConnectionConfig,
  type RestoreOptions,
  type Rung,
  type SnapshotAction,
  type SnapshotPlan,
  type StatementSummary,
} from '@suite/contracts';
import { classify } from '@suite/sql-tools';

import { savedGrantsOf } from '#core/files';
import { requireDatabaseFile } from '#core/runtime/connection-files';
import { checkAppReads, summaries } from '#core/runtime/table/statements';
import type { CoreServices, InternalSessionKey, JobHandle, ManagedSession, OriginPort } from '#core/services';
import type { SnapshotRow } from '#core/store/types';
import { dumpWithTool } from '#core/transfer/backup';
import { backupSqlite } from '#core/transfer/backup/sqlite';
import { ensureOpen, jobSession, throwIfCancelled } from '#core/transfer/common';
import { restoreWithTool } from '#core/transfer/restore';
import { mysqlRestoreArgs } from '#core/transfer/restore/mysql';
import { pgRestoreArgs } from '#core/transfer/restore/postgres';
import { restoreSqlite } from '#core/transfer/restore/sqlite';
import type { ToolEndpoint } from '#core/transfer/tools/secrets';
import type { CloneSecrets } from './masking/sql';
import { chooseTool, toolsOf } from '#core/transfer/tools/status';
import {
  isOwnSnapshotDatabase,
  isReservedDatabase,
  isSystemDatabase,
  restoreDatabaseName,
  snapshotDatabaseName,
} from './names';
import { refusal, requireLocal, type SnapshotTarget } from './targets';

// The method per engine (capture and snapshot design §10.1, WP 13.19a): what a snapshot, a restore and a remove plan
// to do, as the steps and approval they show, and the run that does exactly that once applied.
// - SQLite: the online backup to <dataDir>/snapshots/<id>.sqlite; restored by a copy renamed over the file, only while
//   the connection is closed.
// - Postgres: `CREATE DATABASE <db>__snap_<id> TEMPLATE <db>` on the server while no other session uses the source,
//   else pg_dump's custom format to <id>.dump (warning `otherSessions`); restored from the template or by pg_restore.
// - MySQL and MariaDB: the dump tool (single transaction, routines, triggers, events) to <id>.sql; loaded by the client.
// Every statement goes through the safety gate on origin `restore`; {brand}'s own reads pass checkAppReads. The server
// work runs on a session of the `postgres` database, so {brand}'s own session never holds the source or the target.

/** What a plan shows, what it asks, what it gates, and what it runs once approved. */
export interface Built {
  plan: Omit<SnapshotPlan, 'planId'>;
  approval: Pick<ApprovalRequest, 'riskClass' | 'target' | 'context' | 'summary'> & { atLeast?: Rung };
  /** The connection the job runs for. */
  connectionId: string;
  /** The statements the safety gate judges, on the session key the plan's confirmation is bound to. */
  gate: { connectionId: string; sessionKey: InternalSessionKey; statements: StatementSummary[] } | null;
  run(job: JobHandle): Promise<{ snapshotId: string; reason: 'created' | 'removed' | 'restored' } | null>;
}

export interface BuildContext {
  services: CoreServices;
  /** The window that asked: tool and sign-in prompts go to it. */
  origin: OriginPort;
  signal?: AbortSignal;
  /** The snapshot a create makes: chosen with the plan, so apply rebuilds the same one. */
  newId: string;
  /** What made it: the user, or `sites`' seeded and before-migrate snapshots. */
  made: SnapshotRow['origin'];
  label: string | null;
  siteId: string | null;
  /** Stores the record and tells every window; the service's, so retention and the cap apply. */
  created(row: SnapshotRow): Promise<void>;
  removed(row: SnapshotRow): Promise<void>;
  /** An automatic snapshot the create plan retires (§11): forgotten, and every window told. */
  retired(row: SnapshotRow): void;
  /** Drops the connection's cached catalog after a restore changed it, as transfer.restore does. */
  invalidate(connectionId: string): void;
  /** A clone's salt and date shift (WP 13.19c): made with its plan and kept with it, so apply builds the same one. */
  secrets?: CloneSecrets;
  /** Whether a record belongs to work running now in this core: a clone's staging record is a leftover otherwise. */
  busy?: (id: string) => boolean;
}

/** The database Postgres work runs from: never the source or the target, which must have no session. */
export const MAINTENANCE = 'postgres';

const BACKUP: BackupOptions = {
  format: 'custom',
  schemaOnly: false,
  dataOnly: false,
  includeTables: [],
  excludeTables: [],
  noOwner: true,
  noPrivileges: true,
  singleTransaction: true,
  routines: true,
  triggers: true,
  events: true,
  extraArgs: [],
};
const RESTORE: RestoreOptions = { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] };
/** pg_restore as pg_dump's --no-owner --no-privileges archive needs it (review of #364). */
const PG_RESTORE: RestoreOptions = { ...RESTORE, extraArgs: ['--no-owner', '--no-privileges'] };
const optionsFor = (engine: string): RestoreOptions => (engine === 'postgres' ? PG_RESTORE : RESTORE);
/** The tool names the plan shows; the run uses the one chooseTool finds. */
const DUMP_SHOWN: Record<string, string[]> = {
  postgres: ['pg_dump', '--format=custom', '--no-owner', '--no-privileges'],
  mysql: ['mysqldump', '--single-transaction', '--routines', '--triggers', '--events'],
  mariadb: ['mariadb-dump', '--single-transaction', '--routines', '--triggers', '--events'],
};
/** The connection's endpoint for a shown argv: its host, port and user as saved, never a password. */
export const shownEndpoint = (config: ConnectionConfig): ToolEndpoint => ({
  host: config.host ?? 'localhost',
  port: config.port ?? 5432,
  socketPath: config.socketPath,
  user: config.user ?? '',
  password: null,
  database: null,
  ssl: config.ssl,
});

/** The load the plan shows, built by the same builders the run's tool gets (review of #364). */
function loadShown(config: ConnectionConfig, database: string): string[] {
  if (config.engine === 'postgres')
    return ['pg_restore', ...pgRestoreArgs(shownEndpoint(config), database, PG_RESTORE, '<snapshot file>')];
  return [
    config.engine === 'mariadb' ? 'mariadb' : 'mysql',
    ...mysqlRestoreArgs('<option file>', database, RESTORE),
  ];
}

export const snapshotsDir = (dataDir: string): string => path.join(dataDir, 'snapshots');
const extensionOf = (method: SnapshotRow['method'], engine: string): string =>
  method === 'file' ? 'sqlite' : engine === 'postgres' ? 'dump' : 'sql';
export const snapshotFile = (
  dataDir: string,
  id: string,
  method: SnapshotRow['method'],
  engine: string,
): string => path.join(snapshotsDir(dataDir), `${id}.${extensionOf(method, engine)}`);

/** The snapshots folder, the user's alone. */
export async function ownSnapshotsDir(dataDir: string): Promise<string> {
  const dir = snapshotsDir(dataDir);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  return dir;
}

/** The same key at plan and at apply, so the plan's confirmation token redeems exactly this action. */
export const gateKey = (action: SnapshotAction, newId: string): InternalSessionKey =>
  `job:snapshot:${createHash('sha256')
    .update(JSON.stringify([action, newId]))
    .digest('hex')
    .slice(0, 24)}`;

/** One statement for the safety gate, classified as the gate's own checks would. */
export const statement = (sql: string, dialect: Parameters<typeof classify>[1]): StatementSummary => ({
  index: 0,
  sql,
  start: 0,
  end: sql.length,
  classification: classify(sql, dialect),
});
/** A synthetic line naming a file replacement, for the gate and its confirmation (as transfer.restore's). */
const naming = (sql: string): StatementSummary => ({
  index: 0,
  sql,
  start: 0,
  end: sql.length,
  classification: { kind: 'write', destructive: true, reasons: ['drop'], returnsRows: false },
});
export const reindexed = (statements: StatementSummary[]) => statements.map((s, index) => ({ ...s, index }));

/** What {brand}'s own reads need of a build: the services, the window that asked, its signal, an id for the session. */
export type ReadContext = Pick<BuildContext, 'services' | 'origin' | 'signal' | 'newId'>;

/**
 * {brand}'s own reads at plan time, on a session of its own, through checkAppReads: on Postgres's maintenance database
 * unless `database` names another (a clone reads its source's schema there).
 */
export async function reads<T>(
  ctx: ReadContext,
  config: ConnectionConfig,
  run: (read: (sql: string) => Promise<unknown[][]>, session: ManagedSession) => Promise<T>,
  database?: string,
): Promise<T> {
  const { services } = ctx;
  await ensureOpen(services, config.id, ctx.origin);
  const key: InternalSessionKey = `job:snapshot-read:${ctx.newId}`;
  const session = await services.connections.session(
    config.id,
    key,
    config.engine === 'postgres' ? { database: database ?? MAINTENANCE } : {},
  );
  try {
    const read = async (sql: string) => {
      await checkAppReads(
        services.safety,
        config.id,
        key,
        summaries([sql], session.dialect().sqlToolsDialect),
      );
      const rows: unknown[][] = [];
      await session.execute(sql, {
        origin: 'app',
        signal: ctx.signal ?? new AbortController().signal,
        batchSize: 100,
        onColumns: () => undefined,
        onRows: (batch) => {
          rows.push(...batch);
          return Promise.resolve();
        },
      });
      return rows;
    };
    return await run(read, session);
  } finally {
    await services.connections.closeSession(config.id, key).catch(() => undefined);
  }
}

interface ServerFacts {
  exists: boolean;
  /** Sessions other programs hold on the database (Postgres); {brand}'s own aren't counted. */
  sessions: number;
  bytes: number | null;
}

export async function serverFacts(
  ctx: ReadContext,
  config: ConnectionConfig,
  database: string,
): Promise<ServerFacts> {
  return reads(ctx, config, async (read, session) => {
    const lit = session.dialect().literal(database);
    if (config.engine === 'postgres') {
      const [row] = await read(
        // Other programs' sessions only: {brand}'s own (its application_name) are ended for the job (review of #364).
        `SELECT pg_database_size(datname), (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname AND a.application_name <> ${session.dialect().literal(brand.name)}) FROM pg_database d WHERE datname = ${lit}`,
      );
      return row
        ? { exists: true, bytes: Number(row[0]), sessions: Number(row[1]) }
        : { exists: false, bytes: null, sessions: 0 };
    }
    const [row] = await read(
      `SELECT (SELECT COALESCE(SUM(DATA_LENGTH + INDEX_LENGTH), 0) FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${lit}) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ${lit}`,
    );
    return row
      ? { exists: true, bytes: Number(row[0]), sessions: 0 }
      : { exists: false, bytes: null, sessions: 0 };
  });
}

/** The server statements a job runs, on its own session of the maintenance database. */
export async function runStatements(
  ctx: BuildContext,
  job: JobHandle,
  config: ConnectionConfig,
  sqls: string[],
) {
  const session = await jobSession(
    ctx.services,
    config.id,
    job,
    config.engine === 'postgres' ? MAINTENANCE : null,
  );
  for (const sql of sqls) {
    throwIfCancelled(job.signal);
    await session.execute(sql, {
      origin: 'restore',
      signal: job.signal,
      batchSize: 1,
      onColumns: () => undefined,
      onRows: () => Promise.resolve(),
    });
  }
}

/** A plan's masking parts, which only clones (WP 13.19c) fill. */
const empty = (): Pick<SnapshotPlan, 'masking' | 'checkByHand'> => ({ masking: [], checkByHand: [] });

/**
 * Ends {brand}'s own sessions on a Postgres database, its query tabs' included, for a statement that needs none there
 * (review of #364): matched by {brand}'s application_name, never another program's. Not the job's own session.
 */
export const endOwnSessions = (dialect: { literal(value: string): string }, database: string): string =>
  `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = ${dialect.literal(brand.name)} AND pid <> pg_backend_pid() AND datname = ${dialect.literal(database)}`;

const AUTOMATIC: ReadonlySet<SnapshotRow['origin']> = new Set(['seeded', 'beforeMigrate']);

/** The file a snapshot needs, a real one, or NOT_FOUND: checked before anything is dropped (review of #364). */
async function requireFile(snapshot: SnapshotRow): Promise<string> {
  const found = snapshot.file === null ? null : await lstat(snapshot.file).catch(() => null);
  if (snapshot.file === null || !found?.isFile())
    throw suiteError('NOT_FOUND', 'That snapshot’s file is gone: remove the snapshot');
  return snapshot.file;
}

/**
 * The automatic snapshots a new one of `made` retires (§11: the newest snapshots.autoKeep per database are kept), as
 * steps and gated statements of the creating plan, so they are approved with it (review of #364); and their removal.
 */
function retirement(ctx: BuildContext, config: ConnectionConfig, database: string) {
  const { services } = ctx;
  if (!AUTOMATIC.has(ctx.made)) return { steps: [], sqls: [], run: () => Promise.resolve() };
  const keep = services.store.settings.get()['snapshots.autoKeep'];
  const retiring = services.store.snapshots
    .list()
    .filter(
      (row) =>
        AUTOMATIC.has(row.origin) &&
        row.connectionId === config.id &&
        row.database === database &&
        row.bytes !== null,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .slice(keep - 1);
  const drops = new Map(
    retiring.flatMap((row) => (row.method === 'template' ? [[row.id, dropOwnSql(services, row)]] : [])),
  );
  return {
    steps: retiring.map((row) => ({
      title: `Remove the older ${row.origin} snapshot of ${database} from ${row.createdAt}`,
      sql: drops.get(row.id) ?? null,
      argv: null,
    })),
    sqls: [...drops.values()],
    run: async (job: JobHandle) => {
      for (const row of retiring) {
        const drop = drops.get(row.id);
        if (drop === undefined) await removeFile(row.file);
        else await runStatements(ctx, job, config, [drop]);
        ctx.retired(row);
      }
    },
  };
}

/** §12: a snapshot reads, and writes only {brand}'s own files or `__snap_` databases: `write` in its environment. */
export async function createPlan(
  ctx: BuildContext,
  action: Extract<SnapshotAction, { action: 'create' }>,
): Promise<Built> {
  const { services } = ctx;
  const target = requireLocal(services, action.connectionId);
  const { config } = target;
  const { database } = action;
  const approval = {
    riskClass: 'write' as const,
    target: `${config.name}/${database}`,
    context: { tag: target.tag, name: config.name },
    summary: `Take a snapshot of ${database} on ${config.name}`,
  };
  const record = (
    method: SnapshotRow['method'],
    bytes: number | null,
    file: string | null,
    serverName: string | null,
  ): SnapshotRow => ({
    id: ctx.newId,
    kind: 'restorable',
    engine: config.engine,
    connectionId: config.id,
    database,
    method,
    file,
    serverName,
    label: ctx.label,
    origin: ctx.made,
    siteId: ctx.siteId,
    bytes,
    createdAt: new Date().toISOString(),
  });

  const retire = retirement(ctx, config, database);
  if (config.engine === 'sqlite') {
    const source = await requireDatabaseFile(config, savedGrantsOf(services));
    const bytes = (await stat(source).catch(() => null))?.size ?? null;
    return {
      plan: {
        action: 'create',
        target: null,
        steps: [
          { title: `Copy ${database} with SQLite’s online backup`, sql: null, argv: null },
          ...retire.steps,
        ],
        ...empty(),
        estimateBytes: bytes,
        confirmation: null,
        warnings: [],
      },
      approval,
      connectionId: config.id,
      gate: null,
      run: async (job) => {
        const file = snapshotFile(services.paths.dataDir, ctx.newId, 'file', 'sqlite');
        await ownSnapshotsDir(services.paths.dataDir);
        await backupSqlite(source, file, job.signal, (done, total, size) =>
          job.progress({ processed: done * size, total: total * size, unit: 'bytes' }),
        );
        await chmod(file, 0o600);
        await ctx.created(record('file', (await stat(file)).size, file, null));
        await retire.run(job);
        return { snapshotId: ctx.newId, reason: 'created' };
      },
    };
  }

  if (toolsOf(config.engine).dump.length === 0)
    throw suiteError('UNSUPPORTED', `Snapshots aren’t available for ${config.engine}`);
  const facts = await serverFacts(ctx, config, database);
  if (!facts.exists) throw suiteError('NOT_FOUND', `Database ${database} not found on ${config.name}`);
  const template = config.engine === 'postgres' && facts.sessions === 0 && database !== MAINTENANCE;
  const warnings: SnapshotPlan['warnings'] =
    config.engine === 'postgres' && !template ? ['otherSessions'] : [];

  if (template) {
    const dialect = services.connections.dialect(config.id);
    const serverName = snapshotDatabaseName(database, ctx.newId);
    const sql = `CREATE DATABASE ${dialect.quoteIdentifier(serverName)} TEMPLATE ${dialect.quoteIdentifier(database)}`;
    const sqls = [endOwnSessions(dialect, database), sql];
    const gate = {
      connectionId: config.id,
      sessionKey: gateKey(action, ctx.newId),
      statements: reindexed(
        [...sqls, ...retire.sqls].map((each) => statement(each, dialect.sqlToolsDialect)),
      ),
    };
    return {
      plan: {
        action: 'create',
        target: null,
        steps: [
          {
            title: `End ${brand.name}’s own sessions on ${database}, its query tabs’ included`,
            sql: sqls[0]!,
            argv: null,
          },
          { title: `Copy ${database} on its server`, sql, argv: null },
          ...retire.steps,
        ],
        ...empty(),
        estimateBytes: facts.bytes,
        confirmation: null,
        warnings,
      },
      approval,
      connectionId: config.id,
      gate,
      run: async (job) => {
        // The record first, with no size: a crash between here and the end leaves it listed as a leftover to remove.
        services.store.snapshots.put(record('template', null, null, serverName));
        try {
          await runStatements(ctx, job, config, sqls);
        } catch (error) {
          // The copy failed: there is nothing on the server for the record to name (review of #364).
          services.store.snapshots.remove(ctx.newId);
          throw error;
        }
        const done = await serverFacts(ctx, config, serverName).catch(() => null);
        await ctx.created(record('template', done?.bytes ?? 0, null, serverName));
        await retire.run(job);
        return { snapshotId: ctx.newId, reason: 'created' };
      },
    };
  }

  return {
    plan: {
      action: 'create',
      target: null,
      steps: [
        { title: `Dump ${database}`, sql: null, argv: [...(DUMP_SHOWN[config.engine] ?? []), database] },
        ...retire.steps,
      ],
      ...empty(),
      estimateBytes: facts.bytes,
      confirmation: null,
      warnings,
    },
    approval,
    connectionId: config.id,
    gate: null,
    run: async (job) => {
      const endpoint = await services.connections.toolEndpoint(config.id, database, ctx.origin);
      const tool = await chooseTool(services, config.id, toolsOf(config.engine).dump, 'dumpTool', {
        windowId: ctx.origin.windowId,
        signal: job.signal,
      });
      const file = snapshotFile(services.paths.dataDir, ctx.newId, 'dump', config.engine);
      await ownSnapshotsDir(services.paths.dataDir);
      await dumpWithTool(services, job, {
        engine: config.engine,
        tool,
        endpoint,
        database,
        options: config.engine === 'postgres' ? BACKUP : { ...BACKUP, format: 'plain' },
        filePath: file,
      });
      await chmod(file, 0o600);
      await ctx.created(record('dump', (await stat(file)).size, file, null));
      await retire.run(job);
      return { snapshotId: ctx.newId, reason: 'created' };
    },
  };
}

/** §12: into a new database, `write` in its environment; replacing one, `destructive`, at least typed with its name. */
export function intoApproval(
  target: SnapshotTarget,
  database: string,
  replaced: boolean,
  summary: string,
): Built['approval'] {
  const { config } = target;
  return replaced
    ? {
        riskClass: 'destructive',
        target: `${config.name}/${database}`,
        context: { tag: target.tag, name: database },
        summary: `${summary}, replacing it`,
        atLeast: 'typed',
      }
    : {
        riskClass: 'write',
        target: `${config.name}/${database}`,
        context: { tag: target.tag, name: config.name },
        summary,
      };
}

export async function restorePlan(
  ctx: BuildContext,
  action: Extract<SnapshotAction, { action: 'restore' }>,
  snapshot: SnapshotRow,
): Promise<Built> {
  const { services } = ctx;
  const into = requireLocal(services, action.into.connectionId);
  const { config } = into;
  const { database } = action.into;
  // The #352 note: a snapshot goes back only into the engine it came from.
  if (config.engine !== snapshot.engine)
    throw suiteError(
      'INVALID_INPUT',
      `A ${snapshot.engine} snapshot can’t be restored into ${config.name}, a ${config.engine} database`,
    );
  // Review of #364: a restore never replaces one of {brand}'s own databases, a snapshot's copy among them; nor (the
  // review of #381) one of the server's own.
  if (isSystemDatabase(config.engine, database))
    throw suiteError('INVALID_INPUT', `${database} is the server’s own database: restore into another`);
  if (isReservedDatabase(database))
    throw suiteError(
      'INVALID_INPUT',
      `${database} is one of ${brand.name}’s own databases: restore into another`,
    );
  // A template copy lives on its own server: restored there only.
  if (snapshot.method === 'template' && config.id !== snapshot.connectionId)
    throw suiteError(
      'INVALID_INPUT',
      'A copy kept on its server restores only into that server’s connection',
    );
  const label = snapshot.label ?? `the snapshot of ${snapshot.database}`;
  const summary = `Restore ${label} into ${config.name}/${database}`;
  const shown = (replaced: boolean) => ({
    connectionName: config.name,
    database,
    environment: into.tag,
    replaced,
  });

  if (config.engine === 'sqlite') {
    const file = await requireDatabaseFile(config, savedGrantsOf(services));
    const closed = () => {
      if (services.connections.info(config.id))
        throw refusal('otherSessions', `${config.name} is open`, 'Close the connection to replace its file.');
    };
    closed();
    await requireFile(snapshot);
    const gate = {
      connectionId: config.id,
      sessionKey: gateKey(action, ctx.newId),
      statements: [naming(`-- Replace ${file} with ${label}`)],
    };
    return {
      plan: {
        action: 'restore',
        target: shown(true),
        steps: [{ title: `Copy ${label} beside ${database}, then rename it over it`, sql: null, argv: null }],
        ...empty(),
        estimateBytes: snapshot.bytes,
        confirmation: null,
        warnings: [],
      },
      approval: intoApproval(into, database, true, summary),
      connectionId: config.id,
      gate,
      run: async (job) => {
        // Again just before the copy: the connection may have been opened since the plan (review of #364).
        closed();
        await restoreSqlite(await requireFile(snapshot), file, job.signal);
        return { snapshotId: snapshot.id, reason: 'restored' };
      },
    };
  }

  const template = snapshot.method === 'template';
  /** What the restore needs, checked at plan and again in the run, before anything is dropped. */
  const source = async () => {
    if (!template) return requireFile(snapshot);
    if (!(await serverFacts(ctx, config, snapshot.serverName!)).exists)
      throw suiteError('NOT_FOUND', 'That snapshot’s copy is gone from its server: remove the snapshot');
    return null;
  };
  await source();
  const facts = await serverFacts(ctx, config, database);
  const dialect = services.connections.dialect(config.id);
  const q = (name: string) => dialect.quoteIdentifier(name);
  const postgres = config.engine === 'postgres';
  // Postgres builds the copy under a name of its own, then drops the target and renames the copy: a failure before the
  // drop leaves the target as it was (review of #364). MySQL can't rename a database, so it drops and loads in place.
  const building = postgres ? restoreDatabaseName(database, ctx.newId) : database;
  const replace = facts.exists
    ? [
        ...(postgres
          ? [
              {
                title: `End ${brand.name}’s own sessions on ${database}`,
                sql: endOwnSessions(dialect, database),
              },
            ]
          : []),
        { title: `Drop ${database}`, sql: `DROP DATABASE ${q(database)}` },
      ]
    : [];
  const create = {
    title: template ? `Copy ${label} on its server` : `Create ${building}`,
    sql: template
      ? `CREATE DATABASE ${q(building)} TEMPLATE ${q(snapshot.serverName!)}`
      : `CREATE DATABASE ${q(building)}`,
  };
  const rename = postgres
    ? [{ title: `Name the copy ${database}`, sql: `ALTER DATABASE ${q(building)} RENAME TO ${q(database)}` }]
    : [];
  const load = template ? [] : [{ title: `Load ${label}`, sql: null, argv: loadShown(config, building) }];
  const before = postgres ? [create] : [...replace, create];
  const after = postgres ? [...replace, ...rename] : [];
  const steps: SnapshotPlan['steps'] = [
    ...before.map((step) => ({ ...step, argv: null })),
    ...load,
    ...after.map((step) => ({ ...step, argv: null })),
  ];
  const sqls = [...before, ...after].map((step) => step.sql);
  return {
    plan: {
      action: 'restore',
      target: shown(facts.exists),
      steps,
      ...empty(),
      estimateBytes: snapshot.bytes,
      confirmation: null,
      warnings: [],
    },
    approval: intoApproval(into, database, facts.exists, summary),
    connectionId: config.id,
    gate: {
      connectionId: config.id,
      sessionKey: gateKey(action, ctx.newId),
      statements: reindexed(sqls.map((sql) => statement(sql, dialect.sqlToolsDialect))),
    },
    run: async (job) => {
      // Before anything is dropped: local still, the snapshot still there, and the tool and the sign-in at hand.
      requireLocal(services, config.id);
      const file = await source();
      const tool =
        file === null
          ? null
          : {
              endpoint: await services.connections.toolEndpoint(config.id, building, ctx.origin),
              chosen: await chooseTool(
                services,
                config.id,
                toolsOf(config.engine).restore.filter((name) => name !== 'psql'),
                'restoreTool',
                { windowId: ctx.origin.windowId, signal: job.signal },
              ),
            };
      const sqlsOf = (group: { sql: string }[]) => group.map((step) => step.sql);
      let targetGone = false;
      try {
        await runStatements(ctx, job, config, sqlsOf(before));
        if (tool !== null && file !== null)
          await restoreWithTool(services, job, {
            engine: config.engine,
            tool: tool.chosen,
            endpoint: tool.endpoint,
            database: building,
            options: optionsFor(config.engine),
            filePath: file,
            custom: postgres,
            bytes: snapshot.bytes ?? 0,
          });
        if (postgres) {
          await runStatements(ctx, job, config, sqlsOf(replace));
          targetGone = replace.length > 0;
          await runStatements(ctx, job, config, sqlsOf(rename));
        }
      } catch (error) {
        // Once the target is gone, the copy is all there is of it: kept, and named.
        if (targetGone)
          throw suiteError(
            'IO_ERROR',
            `${database} was dropped, but the restored copy couldn’t take its name: it is kept as ${building}`,
          );
        // Before that, the copy that never became the target goes; the target, untouched, stays.
        if (postgres)
          await runStatements(ctx, job, config, [`DROP DATABASE IF EXISTS ${q(building)}`]).catch(
            () => undefined,
          );
        throw error;
      } finally {
        ctx.invalidate(config.id);
      }
      return { snapshotId: snapshot.id, reason: 'restored' };
    },
  };
}

/**
 * The DROP DATABASE IF EXISTS of a template snapshot, after checking again that the name is its own and the server
 * local; IF EXISTS, so a crash's leftover whose copy never got made goes too.
 */
export function dropOwnSql(services: CoreServices, snapshot: SnapshotRow): string {
  requireLocal(services, snapshot.connectionId);
  if (snapshot.serverName === null || !isOwnSnapshotDatabase(snapshot.serverName, snapshot.id))
    throw suiteError(
      'INTERNAL',
      `${snapshot.serverName ?? 'That database'} isn’t this snapshot’s own database`,
    );
  return `DROP DATABASE IF EXISTS ${services.connections.dialect(snapshot.connectionId).quoteIdentifier(snapshot.serverName)}`;
}

/** Deletes a snapshot's file, by lstat: a link is removed, never followed. */
export async function removeFile(file: string | null): Promise<void> {
  if (file === null) return;
  const found = await lstat(file).catch(() => null);
  if (found !== null && !found.isDirectory()) await rm(file, { force: true });
}

export async function removePlan(
  ctx: BuildContext,
  action: Extract<SnapshotAction, { action: 'remove' }>,
  snapshot: SnapshotRow,
): Promise<Built> {
  const { services } = ctx;
  const target = requireLocal(services, snapshot.connectionId);
  const { config } = target;
  const approval = {
    riskClass: 'write' as const,
    target: `${config.name}/${snapshot.database}`,
    context: { tag: target.tag, name: config.name },
    summary: `Remove the snapshot of ${snapshot.database}`,
  };
  const done = async () => {
    await ctx.removed(snapshot);
    return { snapshotId: snapshot.id, reason: 'removed' as const };
  };
  if (snapshot.method !== 'template')
    return {
      plan: {
        action: 'remove',
        target: null,
        steps: [{ title: 'Delete the snapshot’s file', sql: null, argv: null }],
        ...empty(),
        estimateBytes: null,
        confirmation: null,
        warnings: [],
      },
      approval,
      connectionId: config.id,
      gate: null,
      run: async () => {
        await removeFile(snapshot.file);
        return done();
      },
    };
  await ensureOpen(services, config.id, ctx.origin);
  const sql = dropOwnSql(services, snapshot);
  const dialect = services.connections.dialect(config.id);
  return {
    plan: {
      action: 'remove',
      target: null,
      steps: [{ title: 'Drop the snapshot’s copy on its server', sql, argv: null }],
      ...empty(),
      estimateBytes: null,
      confirmation: null,
      warnings: [],
    },
    approval,
    connectionId: config.id,
    gate: {
      connectionId: config.id,
      sessionKey: gateKey(action, ctx.newId),
      statements: [statement(sql, dialect.sqlToolsDialect)],
    },
    run: async (job) => {
      await runStatements(ctx, job, config, [dropOwnSql(services, snapshot)]);
      return done();
    },
  };
}
