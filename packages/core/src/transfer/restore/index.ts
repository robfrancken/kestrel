import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import {
  suiteError,
  type ConfirmationRequired,
  type RestoreOptions,
  type StatementSummary,
} from '@suite/contracts';
import { classify } from '@suite/sql-tools';

import { savedGrantsOf } from '#core/files';
import { engineUsesFile, requireDatabaseFile } from '#core/runtime/connection-files';
import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices, InternalSessionKey, JobHandle, OriginPort } from '#core/services';
import { jobSession } from '../common';
import { ioError } from '../io';
import { moreStatementsNotShown, summarizeSqlFile } from '../sql-file/summary';
import { runToolInJob, toolTempDir } from '../tools/job';
import { pgEnvironment, withMysqlOptionFile, type ToolEndpoint } from '../tools/secrets';
import { chooseTool, configOf, toolsOf } from '../tools/status';
import { mysqlRestoreArgs } from './mysql';
import { isCustomDump, pgRestoreArgs, psqlArgs } from './postgres';
import { restoreSqlite } from './sqlite';

// transfer.restore (spec 02 §5.19, WP 2.5 item 5): gated with origin `restore` and a summary naming the target and
// the file; then psql or pg_restore, the mysql or mariadb client, or SQLite's file replacement. The tool's run is
// restoreWithTool, which takes a running job, so snapshots run it inside their own (WP 13.19a).

export interface RestoreParams {
  connectionId: string;
  database: string | null;
  filePath: string;
  options: RestoreOptions;
  confirmationToken?: string;
}

/** Statements of a plain dump shown in the confirmation, after the line naming the target. */
const SHOWN_STATEMENTS = 999;

/** The confirmation's first line: what is restored where. Always a write; destructive when it replaces data. */
function namingStatement(sql: string, destructive: boolean): StatementSummary {
  return {
    index: 0,
    sql,
    start: 0,
    end: sql.length,
    classification: { kind: 'write', destructive, reasons: destructive ? ['drop'] : [], returnsRows: false },
  };
}

const reindexed = (statements: StatementSummary[]): StatementSummary[] =>
  statements.map((s, index) => ({ ...s, index }));

/** `signal`: the request's, which closes a "Run a program?" box for the restore tool when the window goes away. */
export async function startRestore(
  services: CoreServices,
  params: RestoreParams,
  origin: OriginPort,
  signal?: AbortSignal,
): Promise<{ jobId: string } | ConfirmationRequired> {
  const { connectionId, filePath, options } = params;
  const config = configOf(services, connectionId);
  // ROB-121: the database file of an engine that opens one, the one the user chose (by its real path), before anything
  // is touched. Only SQLite's file goes to SQLite's restore (ROB-138): another such engine has no restore yet.
  const target = engineUsesFile(services.drivers, config.engine)
    ? await requireDatabaseFile(config, savedGrantsOf(services))
    : null;
  const file = await stat(filePath).catch((error: unknown) => {
    throw ioError(error, `Opening ${filePath}`);
  });
  if (!file.isFile()) throw suiteError('IO_ERROR', `${filePath} is not a file`);
  const title = `Restore ${path.basename(filePath)} into ${config.name}`;

  /** A token confirms this file, at this size and time, into this database only. */
  const gateKey = (database: string | null): InternalSessionKey => {
    const identity = JSON.stringify([path.resolve(filePath), file.size, file.mtimeMs, database]);
    return `job:restore:${createHash('sha256').update(identity).digest('hex').slice(0, 24)}`;
  };
  const gate = (statements: StatementSummary[], database: string | null) =>
    services.safety.check({
      connectionId,
      sessionKey: gateKey(database),
      statements: reindexed(statements),
      origin: 'restore',
      ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
    });

  if (config.engine === 'sqlite' && target !== null) {
    if (services.connections.info(connectionId))
      throw suiteError('INVALID_INPUT', `${config.name} is open`, {
        hint: 'Close the connection to replace its file, or open the backup as a new connection.',
      });
    const allowed = await gate([namingStatement(`-- Replace ${target} with ${filePath}`, true)], null);
    if ('status' in allowed) return allowed;
    const info = services.jobs.start('restore', { connectionId, title, origin }, async (job) => {
      await restoreSqlite(filePath, target, job.signal);
      job.progress({ processed: file.size, total: file.size, unit: 'bytes' });
      return { summary: `${config.name} restored from ${path.basename(filePath)}` };
    });
    return { jobId: info.jobId };
  }

  const { restore } = toolsOf(config.engine);
  if (restore.length === 0) throw suiteError('UNSUPPORTED', `Restore is not available for ${config.engine}`);
  const endpoint = await services.connections.toolEndpoint(connectionId, params.database, origin);
  const database = params.database ?? endpoint.database;
  if (database === null) throw suiteError('INVALID_INPUT', 'Choose the database to restore into');
  const dialect = services.connections.dialect(connectionId);
  const custom = config.engine === 'postgres' && isCustomDump(filePath);
  const tool = await chooseTool(
    services,
    connectionId,
    config.engine === 'postgres' ? [custom ? 'pg_restore' : 'psql'] : restore,
    'restoreTool',
    { windowId: origin.windowId, signal },
  );

  // The job creates the target database first (pg_restore --create would restore into the archive's own database).
  const create = options.createDatabase
    ? config.engine === 'postgres'
      ? `CREATE DATABASE ${dialect.quoteIdentifier(database)}`
      : `CREATE DATABASE IF NOT EXISTS ${dialect.quoteIdentifier(database)}`
    : null;
  const statements = [
    namingStatement(`-- Restore ${filePath} into database ${database} of ${config.name}`, options.clean),
  ];
  if (create)
    statements.push({
      index: 0,
      sql: create,
      start: 0,
      end: create.length,
      classification: classify(create, dialect.sqlToolsDialect),
    });
  if (!custom) {
    // The tool reads the file's bytes in the encoding the dump names, so the summary only shows them.
    const summary = await summarizeSqlFile(filePath, dialect.sqlToolsDialect, { replaceInvalid: true });
    statements.push(...summary.statements.slice(0, SHOWN_STATEMENTS));
    // The tools run the whole file: what isn't shown counts as possibly destructive.
    if (!summary.complete || summary.statements.length > SHOWN_STATEMENTS)
      statements.push(moreStatementsNotShown(0));
  }
  const allowed = await gate(statements, database);
  if ('status' in allowed) return allowed;

  const info = services.jobs.start('restore', { connectionId, title, origin }, async (job) => {
    if (create) {
      const session = await jobSession(services, connectionId, job, null);
      await session.execute(create, {
        origin: 'restore',
        signal: job.signal,
        batchSize: 1,
        onColumns: () => undefined,
        onRows: () => Promise.resolve(),
      });
    }
    try {
      await restoreWithTool(services, job, {
        engine: config.engine,
        tool,
        endpoint,
        database,
        options,
        filePath,
        custom,
        bytes: file.size,
      });
    } finally {
      runtimeInternals(services).invalidate(connectionId);
    }
    return { summary: `${path.basename(filePath)} restored into ${database} with ${tool.name}` };
  });
  return { jobId: info.jobId };
}

/** What restoreWithTool runs: the engine's restore tool, chosen, through the tool endpoint, into `database`. */
export interface ToolRestore {
  engine: string;
  tool: { name: string; path: string; version: string | null };
  endpoint: ToolEndpoint;
  database: string;
  options: RestoreOptions;
  filePath: string;
  /** A Postgres custom-format archive, for pg_restore; else plain SQL on stdin. */
  custom: boolean;
  /** The file's size, for progress. */
  bytes: number;
}

/**
 * The restore tool's run, inside a job that is already running (capture and snapshot design §15, WP 13.19a):
 * pg_restore, psql or the mysql or mariadb client, the target database already made. transfer.restore's job and a
 * snapshot's both run it; each gates and approves its own statements first.
 */
export async function restoreWithTool(
  services: CoreServices,
  job: JobHandle,
  run: ToolRestore,
): Promise<void> {
  const { engine, tool, endpoint, database, options, filePath, custom, bytes } = run;
  if (engine === 'postgres') {
    await runToolInJob(
      services,
      job,
      {
        name: tool.name,
        command: tool.path,
        args: custom
          ? pgRestoreArgs(endpoint, database, options, filePath)
          : psqlArgs(endpoint, database, options),
        env: pgEnvironment(endpoint, job.jobId),
        // pg_restore reads the archive itself (it seeks); psql reads stdin, which gives progress in bytes.
        ...(custom ? {} : { input: filePath }),
        secrets: [endpoint.password],
      },
      { total: bytes },
    );
    return;
  }
  const client = tool.name.startsWith('mariadb') ? 'mariadb' : 'mysql';
  await withMysqlOptionFile(await toolTempDir(services), endpoint, client, (optionFile) =>
    runToolInJob(
      services,
      job,
      {
        name: tool.name,
        command: tool.path,
        args: mysqlRestoreArgs(optionFile, database, options),
        env: {},
        input: filePath,
        secrets: [endpoint.password],
      },
      { total: bytes },
    ),
  );
}
