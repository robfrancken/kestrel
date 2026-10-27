import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';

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
import { restoreSqlite } from '#core/transfer/restore/sqlite';
import { chooseTool, toolsOf } from '#core/transfer/tools/status';
import { isOwnSnapshotDatabase, snapshotDatabaseName } from './names';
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
}

/** The database Postgres work runs from: never the source or the target, which must have no session. */
const MAINTENANCE = 'postgres';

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
/** The tool names the plan shows; the run uses the one chooseTool finds. */
const DUMP_SHOWN: Record<string, string[]> = {
  postgres: ['pg_dump', '--format=custom', '--no-owner', '--no-privileges'],
  mysql: ['mysqldump', '--single-transaction', '--routines', '--triggers', '--events'],
  mariadb: ['mariadb-dump', '--single-transaction', '--routines', '--triggers', '--events'],
};
const LOAD_SHOWN: Record<string, string[]> = {
  postgres: ['pg_restore', '--no-owner', '--no-privileges', '--dbname'],
  mysql: ['mysql', '--database'],
  mariadb: ['mariadb', '--database'],
};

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
const gateKey = (action: SnapshotAction, newId: string): InternalSessionKey =>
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
const reindexed = (statements: StatementSummary[]) => statements.map((s, index) => ({ ...s, index }));

/** {brand}'s own reads at plan time, on a session of its own, through checkAppReads. */
async function reads<T>(
  ctx: BuildContext,
  config: ConnectionConfig,
  run: (read: (sql: string) => Promise<unknown[][]>, session: ManagedSession) => Promise<T>,
): Promise<T> {
  const { services } = ctx;
  await ensureOpen(services, config.id, ctx.origin);
  const key: InternalSessionKey = `job:snapshot-read:${ctx.newId}`;
  const session = await services.connections.session(
    config.id,
    key,
    config.engine === 'postgres' ? { database: MAINTENANCE } : {},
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
  /** Sessions on the database other than {brand}'s reading one (Postgres). */
  sessions: number;
  bytes: number | null;
}

async function serverFacts(
  ctx: BuildContext,
  config: ConnectionConfig,
  database: string,
): Promise<ServerFacts> {
  return reads(ctx, config, async (read, session) => {
    const lit = session.dialect().literal(database);
    if (config.engine === 'postgres') {
      const [row] = await read(
        `SELECT pg_database_size(datname), (SELECT count(*) FROM pg_stat_activity a WHERE a.datname = d.datname) FROM pg_database d WHERE datname = ${lit}`,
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
async function runStatements(ctx: BuildContext, job: JobHandle, config: ConnectionConfig, sqls: string[]) {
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

  if (config.engine === 'sqlite') {
    const source = await requireDatabaseFile(config, savedGrantsOf(services));
    const bytes = (await stat(source).catch(() => null))?.size ?? null;
    return {
      plan: {
        action: 'create',
        target: null,
        steps: [{ title: `Copy ${database} with SQLite’s online backup`, sql: null, argv: null }],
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
    const gate = {
      connectionId: config.id,
      sessionKey: gateKey(action, ctx.newId),
      statements: [statement(sql, dialect.sqlToolsDialect)],
    };
    return {
      plan: {
        action: 'create',
        target: null,
        steps: [{ title: `Copy ${database} on its server`, sql, argv: null }],
        ...empty(),
        estimateBytes: facts.bytes,
        confirmation: null,
        warnings,
      },
      approval,
      connectionId: config.id,
      gate,
      run: async (job) => {
        // The record first, with no size: a crash between here and the end leaves it for the sweep, which drops the copy.
        services.store.snapshots.put(record('template', null, null, serverName));
        await runStatements(ctx, job, config, [sql]);
        const done = await serverFacts(ctx, config, serverName).catch(() => null);
        await ctx.created(record('template', done?.bytes ?? 0, null, serverName));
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
      return { snapshotId: ctx.newId, reason: 'created' };
    },
  };
}

/** §12: into a new database, `write` in its environment; replacing one, `destructive`, at least typed with its name. */
function intoApproval(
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
  // The #352 note: a snapshot goes back only into the engine it came from.
  if (config.engine !== snapshot.engine)
    throw suiteError(
      'INVALID_INPUT',
      `A ${snapshot.engine} snapshot can’t be restored into ${config.name}, a ${config.engine} database`,
    );
  const { database } = action.into;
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
    if (services.connections.info(config.id))
      throw refusal('otherSessions', `${config.name} is open`, 'Close the connection to replace its file.');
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
        await restoreSqlite(snapshot.file!, file, job.signal);
        return { snapshotId: snapshot.id, reason: 'restored' };
      },
    };
  }

  const facts = await serverFacts(ctx, config, database);
  const dialect = services.connections.dialect(config.id);
  const q = (name: string) => dialect.quoteIdentifier(name);
  const sqls = [
    ...(facts.exists ? [`DROP DATABASE ${q(database)}`] : []),
    snapshot.method === 'template'
      ? `CREATE DATABASE ${q(database)} TEMPLATE ${q(snapshot.serverName!)}`
      : `CREATE DATABASE ${q(database)}`,
  ];
  const steps: SnapshotPlan['steps'] = [
    ...(facts.exists ? [{ title: `Drop ${database}`, sql: sqls[0]!, argv: null }] : []),
    {
      title: snapshot.method === 'template' ? `Copy ${label} into ${database}` : `Create ${database}`,
      sql: sqls.at(-1)!,
      argv: null,
    },
    ...(snapshot.method === 'template'
      ? []
      : [{ title: `Load ${label}`, sql: null, argv: [...(LOAD_SHOWN[config.engine] ?? []), database] }]),
  ];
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
      // Local only, again, just before anything is dropped.
      requireLocal(services, config.id);
      await runStatements(ctx, job, config, sqls);
      if (snapshot.method !== 'template') {
        const endpoint = await services.connections.toolEndpoint(config.id, database, ctx.origin);
        const names = toolsOf(config.engine).restore.filter((name) => name !== 'psql');
        const tool = await chooseTool(services, config.id, names, 'restoreTool', {
          windowId: ctx.origin.windowId,
          signal: job.signal,
        });
        await restoreWithTool(services, job, {
          engine: config.engine,
          tool,
          endpoint,
          database,
          options: RESTORE,
          filePath: snapshot.file!,
          custom: config.engine === 'postgres',
          bytes: snapshot.bytes ?? 0,
        });
      }
      return { snapshotId: snapshot.id, reason: 'restored' };
    },
  };
}

/** The DROP DATABASE of a template snapshot, after checking again that the name is its own and the server local. */
export function dropOwnSql(services: CoreServices, snapshot: SnapshotRow): string {
  requireLocal(services, snapshot.connectionId);
  if (snapshot.serverName === null || !isOwnSnapshotDatabase(snapshot.serverName, snapshot.id))
    throw suiteError(
      'INTERNAL',
      `${snapshot.serverName ?? 'That database'} isn’t this snapshot’s own database`,
    );
  return `DROP DATABASE ${services.connections.dialect(snapshot.connectionId).quoteIdentifier(snapshot.serverName)}`;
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
      steps: [{ title: 'Drop the snapshot’s database', sql, argv: null }],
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
