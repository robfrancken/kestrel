import { brand } from '@suite/brand';
import {
  suiteError,
  type BackupOptions,
  type ConnectionConfig,
  type RestoreOptions,
  type SnapshotAction,
  type SnapshotPlan,
} from '@suite/contracts';

import type { CoreServices, InternalSessionKey, JobHandle } from '#core/services';
import type { SnapshotRow } from '#core/store/types';
import { dumpToolFlags, mysqlDumpArgs } from '#core/transfer/backup/mysql';
import { pgDumpArgs } from '#core/transfer/backup/postgres';
import { jobSession } from '#core/transfer/common';
import { mysqlRestoreArgs } from '#core/transfer/restore/mysql';
import { psqlArgs } from '#core/transfer/restore/postgres';
import { toolTempDir } from '#core/transfer/tools/job';
import { runPipe, type PipeEnd } from '#core/transfer/tools/run';
import { pgEnvironment, withMysqlOptionFile, type ToolEndpoint } from '#core/transfer/tools/secrets';
import { chooseTool, toolsOf } from '#core/transfer/tools/status';
import {
  endOwnSessions,
  gateKey,
  intoApproval,
  reindexed,
  runStatements,
  serverFacts,
  shownEndpoint,
  statement,
  type Built,
  type BuildContext,
} from '../engines';
import { isReservedDatabase, maskingDatabaseName } from '../names';
import { linkedTags, refusal, requireLocal, targetOf } from '../targets';
import { maskingOf, sessionTables, type SourceTable } from './rules';
import { teamRules, readSource } from './source';
import { checkSql, setterSql, updateSql, type CloneEngine } from './sql';
import { isStagingRecord, MARKER, rowsOf, stagingDrop } from './staging';

// A clone from another environment, masked (capture and snapshot design §10.2, §12 and §13.3, WP 13.19c, workflow
// 11). One plan, every statement in it and in its gate (origin `restore`), bound to the plan's hash:
// 1. drop what interrupted clones left on the target's server (gated here, as retention is in a snapshot's plan);
// 2. create the staging database `<target>__masking_<id>` (on MySQL and MariaDB with its marker);
// 3. stream the chosen tables into it: the source's dump tool piped straight into the target's client, no file;
// 4. empty session tables, then mask each table in one UPDATE, then check every masked column (0 left unmasked, else
//    `maskingIncomplete`);
// 5. only then replace the target: Postgres renames the staging database; MySQL and MariaDB move its tables and drop it.
// Any failure or cancel before the target is touched drops the staging database (name and marker checked); after it,
// the masked staging database is kept and named. A production source is refused, a source that isn't local is always
// masked, and the target is local (§12, Q10, Q12). Postgres, MySQL and MariaDB: a SQLite file is never a staging
// environment's database.

/** Tables per dump run and per RENAME TABLE, so each step's argv and SQL stay within the plan's limits. */
const CHUNK = 40;
const RESTORE: RestoreOptions = { clean: false, createDatabase: false, stopOnError: true, extraArgs: [] };

const chunks = <T>(items: readonly T[]): T[][] =>
  Array.from({ length: Math.ceil(items.length / CHUNK) }, (_, n) => items.slice(n * CHUNK, (n + 1) * CHUNK));

const isCloneEngine = (engine: string): engine is CloneEngine =>
  engine === 'postgres' || engine === 'mysql' || engine === 'mariadb';

/** A table as pg_dump's --table pattern takes it: each part quoted, so no character in it is a wildcard. */
const pgPattern = (table: SourceTable): string =>
  `${[table.schema, table.name].map((part) => `"${part.replaceAll('"', '""')}"`).join('.')}`;

/**
 * The dump runs: one per chunk of tables; on Postgres with more than one chunk, every chunk's tables and rows first,
 * then every chunk's indexes and constraints, so a foreign key never names a table not streamed yet.
 */
function dumpRuns(
  engine: CloneEngine,
  tables: readonly SourceTable[],
): { tables: SourceTable[]; sections: string[] }[] {
  const parts = chunks(tables);
  if (engine !== 'postgres' || parts.length === 1)
    return parts.map((part) => ({ tables: part, sections: [] }));
  return [
    ...parts.map((part) => ({ tables: part, sections: ['--section=pre-data', '--section=data'] })),
    ...parts.map((part) => ({ tables: part, sections: ['--section=post-data'] })),
  ];
}

function dumpOptions(engine: CloneEngine, run: { tables: SourceTable[]; sections: string[] }): BackupOptions {
  return {
    format: 'plain',
    schemaOnly: false,
    dataOnly: false,
    includeTables: run.tables.map((table) => (engine === 'postgres' ? pgPattern(table) : table.name)),
    excludeTables: [],
    noOwner: true,
    noPrivileges: true,
    singleTransaction: true,
    routines: false,
    triggers: true,
    events: false,
    extraArgs: run.sections,
  };
}

/** The dump tool's argv, as the plan shows it (no password) or as it runs. */
function dumpArgs(
  engine: CloneEngine,
  endpoint: ToolEndpoint,
  database: string,
  options: BackupOptions,
  tool: { name: string; version: string | null },
  optionFile = '<option file>',
): string[] {
  return engine === 'postgres'
    ? pgDumpArgs(endpoint, database, options, null)
    : mysqlDumpArgs(optionFile, endpoint, database, options, null, dumpToolFlags(engine, tool));
}

const countOf = (cell: unknown): number =>
  Number(typeof cell === 'object' && cell !== null && 'v' in cell ? (cell as { v: string }).v : cell);

export async function clonePlan(
  ctx: BuildContext,
  action: Extract<SnapshotAction, { action: 'clone' }>,
): Promise<Built> {
  const { services } = ctx;
  const source = targetOf(services, action.from.connectionId);
  const from = source.config;
  const requireSource = () => {
    if ([from.environment, ...linkedTags(services, from.id)].includes('production'))
      throw refusal(
        'productionSource',
        `${from.name} is a production database: clones from production aren’t offered`,
      );
  };
  requireSource();
  if (action.masking === 'none' && !source.local)
    throw refusal(
      'maskingRequired',
      `A clone from ${from.name} is masked by the project file’s rules`,
      'Only a local database clones unmasked.',
    );
  const into = requireLocal(services, action.into.connectionId);
  const { config } = into;
  const { database } = action.into;
  if (isReservedDatabase(database))
    throw suiteError(
      'INVALID_INPUT',
      `${database} is one of ${brand.name}’s own databases: clone into another`,
    );
  if (from.engine !== config.engine)
    throw suiteError(
      'INVALID_INPUT',
      `A clone copies between two ${from.engine} databases, not into ${config.engine}`,
    );
  const engine = config.engine;
  if (!isCloneEngine(engine))
    throw suiteError('UNSUPPORTED', 'Clones copy between Postgres, MySQL or MariaDB servers');
  if (from.id === config.id && action.from.database === database)
    throw suiteError('INVALID_INPUT', 'A clone needs a target other than its source');
  const { secrets } = ctx;
  if (secrets === undefined) throw suiteError('INTERNAL', 'A clone is planned with its secrets');

  const tables = await readSource(ctx, from, action.from.database, action.from.tables);
  const masked = action.masking === 'project';
  const { masking, checkByHand } = masked
    ? maskingOf(tables, teamRules(services, from.id))
    : { masking: [], checkByHand: [] };
  const emptied = masked ? sessionTables(tables) : [];
  const replaced = (await serverFacts(ctx, config, database)).exists;

  const staging = maskingDatabaseName(database, ctx.newId);
  const dialect = services.connections.dialect(config.id);
  const q = (name: string) => dialect.quoteIdentifier(name);
  const pg = engine === 'postgres';
  const qualified = (table: SourceTable) =>
    pg ? `${q(table.schema)}.${q(table.name)}` : `${q(staging)}.${q(table.name)}`;
  const byName = new Map(tables.map((table) => [table.name, table]));
  type Step = { title: string; sql: string };

  // 1. What interrupted clones left on this server, dropped first and approved with this plan.
  const leftovers = services.store.snapshots
    .list()
    .filter(
      (row) =>
        row.connectionId === config.id &&
        row.id !== ctx.newId &&
        isStagingRecord(row) &&
        !(ctx.busy?.(row.id) ?? false),
    )
    .map((row) => ({ row, drop: stagingDrop(services, config, row.serverName!, row.id) }));

  // 2. The staging database.
  const create: Step[] = [
    { title: `Create the staging database ${staging}`, sql: `CREATE DATABASE ${q(staging)}` },
    ...(pg
      ? []
      : [
          {
            title: `Mark ${staging} as this clone’s`,
            sql: `CREATE TABLE ${q(staging)}.${q(MARKER)} (clone_id varchar(36) NOT NULL PRIMARY KEY)`,
          },
          {
            title: 'Name this clone in the marker',
            sql: `INSERT INTO ${q(staging)}.${q(MARKER)} VALUES (${dialect.literal(ctx.newId)})`,
          },
        ]),
  ];

  // 3. The stream, shown as the source's dump tool (its password never shown).
  const runs = dumpRuns(engine, tables);
  const dumpName = toolsOf(engine).dump[0] ?? 'mysqldump';
  const streamSteps: SnapshotPlan['steps'] = runs.map((run) => ({
    title: `Stream ${run.tables.length === 1 ? run.tables[0]!.name : `${run.tables.length} tables`} from ${from.name} into ${staging}${run.sections.length === 1 ? ' (indexes and constraints)' : ''}, through no file`,
    sql: null,
    argv: [
      dumpName,
      ...dumpArgs(engine, shownEndpoint(from), action.from.database, dumpOptions(engine, run), {
        name: dumpName,
        version: null,
      }),
    ],
  }));

  // 4. Session tables emptied, every masked table masked, every masked column checked.
  const columnsOf = new Map<string, typeof masking>();
  for (const entry of masking) columnsOf.set(entry.table, [...(columnsOf.get(entry.table) ?? []), entry]);
  const typed = (entry: (typeof masking)[number]) => ({
    column: entry.column,
    fn: entry.fn,
    type: byName.get(entry.table)?.columns.find((column) => column.name === entry.column)?.type ?? '',
  });
  const mask: Step[] = [
    ...emptied.map((name) => ({
      title: `Empty ${name}: its rows are sessions, every one a secret`,
      sql: `DELETE FROM ${qualified(byName.get(name)!)}`,
    })),
    ...(masking.length > 0
      ? [{ title: 'Set this clone’s salt and date shift', sql: setterSql(engine, null) }]
      : []),
    ...[...columnsOf].map(([name, entries]) => ({
      title: `Mask ${name}`,
      sql: updateSql(engine, dialect, qualified(byName.get(name)!), entries.map(typed)),
    })),
  ];
  const checks = masking.flatMap((entry) => {
    const sql = checkSql(engine, dialect, qualified(byName.get(entry.table)!), typed(entry));
    return sql === null ? [] : [{ title: `Check ${entry.table}.${entry.column} is masked`, sql, entry }];
  });

  // 5. The target replaced, only now.
  const dropTarget: Step[] = replaced
    ? [
        ...(pg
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
  const finalDrop = stagingDrop(services, config, staging, ctx.newId);
  const stagingEnd: Step = {
    title: `End ${brand.name}’s own sessions on ${staging}`,
    sql: endOwnSessions(dialect, staging),
  };
  const rename: Step = {
    title: `Name the masked copy ${database}`,
    sql: `ALTER DATABASE ${q(staging)} RENAME TO ${q(database)}`,
  };
  const moves: Step[] = [
    { title: `Create ${database}`, sql: `CREATE DATABASE ${q(database)}` },
    ...chunks(tables).map((part) => ({
      title: `Move ${part.length === 1 ? part[0]!.name : `${part.length} tables`} into ${database}`,
      sql: `RENAME TABLE ${part.map((table) => `${q(staging)}.${q(table.name)} TO ${q(database)}.${q(table.name)}`).join(', ')}`,
    })),
  ];
  const replace: Step[] = pg
    ? [stagingEnd, ...dropTarget, rename]
    : [...dropTarget, ...moves, ...finalDrop.steps];
  const cleanup = finalDrop.steps.map((step) => ({
    ...step,
    title: `If anything fails or is cancelled: ${step.title.charAt(0).toLowerCase()}${step.title.slice(1)}`,
  }));

  const sqlSteps = (steps: Step[]) => steps.map((step) => ({ ...step, argv: null }));
  const steps: SnapshotPlan['steps'] = [
    ...sqlSteps(leftovers.flatMap(({ drop }) => drop.steps)),
    ...sqlSteps(create),
    ...streamSteps,
    ...sqlSteps([...mask, ...checks.map(({ title, sql }) => ({ title, sql }))]),
    ...sqlSteps(replace),
    ...sqlSteps(cleanup),
  ];
  const sqls = steps.flatMap((step) => (step.sql === null ? [] : [step.sql]));

  const summary = `Clone ${tables.length === 1 ? tables[0]!.name : `${tables.length} tables`} from ${from.name} (${source.tag}) into ${config.name}/${database}${masked ? ', masked' : ''}`;
  const approval = intoApproval(into, database, replaced, summary);

  const record: SnapshotRow = {
    id: ctx.newId,
    kind: 'restorable',
    engine,
    connectionId: config.id,
    database,
    method: 'template',
    file: null,
    serverName: staging,
    label: null,
    origin: 'user',
    siteId: null,
    bytes: null,
    createdAt: new Date().toISOString(),
  };

  return {
    plan: {
      action: 'clone',
      target: { connectionName: config.name, database, environment: into.tag, replaced },
      steps,
      masking,
      checkByHand,
      estimateBytes: null,
      confirmation: null,
      warnings: [],
    },
    // A new database from a source that isn't local still asks, naming the source's environment (§12).
    approval: replaced || source.local ? approval : { ...approval, atLeast: 'confirm' },
    connectionId: config.id,
    gate: {
      connectionId: config.id,
      sessionKey: gateKey(action, ctx.newId),
      statements: reindexed(sqls.map((sql) => statement(sql, dialect.sqlToolsDialect))),
    },
    async run(job) {
      // Before anything is written: the target still local, the source still not production, the sign-ins and tools.
      requireLocal(services, config.id);
      requireSource();
      const origin = ctx.origin;
      const sourceEndpoint = await services.connections.toolEndpoint(from.id, action.from.database, origin);
      const sinkEndpoint = await services.connections.toolEndpoint(config.id, staging, origin);
      const context = { windowId: origin.windowId, signal: job.signal };
      const dumpTool = await chooseTool(services, from.id, toolsOf(engine).dump, 'dumpTool', context);
      const loadTool = await chooseTool(
        services,
        config.id,
        toolsOf(engine).restore.filter((name) => name !== 'pg_restore'),
        'restoreTool',
        context,
      );

      // The record first: a crash from here leaves the staging database listed, never forgotten.
      services.store.snapshots.put(record);
      const stagingKey: InternalSessionKey = `job:${job.jobId}:staging`;
      let targetGone = false;
      try {
        for (const { row, drop } of leftovers) {
          // One whose marker names another clone stays listed; the clone goes on.
          const dropped = await drop.run(ctx, job).then(
            () => true,
            () => false,
          );
          if (dropped) services.store.snapshots.remove(row.id);
        }
        await runStatements(
          ctx,
          job,
          config,
          create.map((step) => step.sql),
        );
        for (const run of runs)
          await stream(services, job, engine, {
            from,
            database: action.from.database,
            run,
            sourceEndpoint,
            sinkEndpoint,
            staging,
            dumpTool,
            loadTool,
          });

        // Masking runs on one session, which alone holds the clone's salt and shift.
        const session = pg
          ? await services.connections.session(config.id, stagingKey, { database: staging })
          : await jobSession(services, config.id, job, null);
        for (const step of mask) {
          const sql = step.sql === setterSql(engine, null) ? setterSql(engine, secrets) : step.sql;
          await rowsOf(session, sql, job.signal);
        }
        for (const { sql, entry } of checks) {
          const [[count] = []] = await rowsOf(session, sql, job.signal);
          if (countOf(count) > 0)
            throw refusal(
              'maskingIncomplete',
              `${entry.table}.${entry.column} still has ${countOf(count)} values that don’t look masked: nothing was cloned`,
            );
        }
        if (pg) {
          await services.connections.closeSession(config.id, stagingKey).catch(() => undefined);
          await runStatements(ctx, job, config, [stagingEnd.sql]);
        }
        const sqlsOf = (group: Step[]) => group.map((step) => step.sql);
        if (dropTarget.length > 0) {
          await runStatements(ctx, job, config, sqlsOf(dropTarget));
          targetGone = true;
        }
        if (pg) {
          await runStatements(ctx, job, config, [rename.sql]);
          services.store.snapshots.remove(record.id);
          return null;
        }
        targetGone = true;
        await runStatements(ctx, job, config, sqlsOf(moves));
        // Moved: what is left is the marker. Dropped by it, or left listed if it no longer names this clone.
        const dropped = await finalDrop.run(ctx, job).then(
          () => true,
          () => false,
        );
        if (dropped) services.store.snapshots.remove(record.id);
        return null;
      } catch (error) {
        if (targetGone)
          throw suiteError(
            'IO_ERROR',
            `${database} was replaced, but the masked copy couldn’t take its place: it is kept as ${staging}`,
          );
        // Before the target is touched, the staging database goes, cancelled or not: its cleanup has its own signal.
        const cleanupJob: JobHandle = { ...job, signal: new AbortController().signal };
        await services.connections.closeSession(config.id, stagingKey).catch(() => undefined);
        const dropped = await finalDrop.run(ctx, cleanupJob).then(
          () => true,
          () => false,
        );
        if (dropped) services.store.snapshots.remove(record.id);
        throw error;
      } finally {
        await services.connections.closeSession(config.id, stagingKey).catch(() => undefined);
        ctx.invalidate(config.id);
      }
    },
  };
}

interface StreamRun {
  from: ConnectionConfig;
  database: string;
  run: { tables: SourceTable[]; sections: string[] };
  sourceEndpoint: ToolEndpoint;
  sinkEndpoint: ToolEndpoint;
  staging: string;
  dumpTool: { name: string; path: string; version: string | null };
  loadTool: { name: string; path: string; version: string | null };
}

/** One dump run piped into the target's client on the staging database (§10.2): no file, both killed on any failure. */
async function stream(
  services: CoreServices,
  job: JobHandle,
  engine: CloneEngine,
  s: StreamRun,
): Promise<void> {
  const options = dumpOptions(engine, s.run);
  const quiet = () => undefined;
  const secrets = [s.sourceEndpoint.password, s.sinkEndpoint.password];
  if (engine === 'postgres') {
    const source: PipeEnd = {
      command: s.dumpTool.path,
      args: dumpArgs(engine, s.sourceEndpoint, s.database, options, s.dumpTool),
      env: pgEnvironment(s.sourceEndpoint, job.jobId),
      secrets,
      onOutput: quiet,
    };
    const sink: PipeEnd = {
      command: s.loadTool.path,
      args: psqlArgs(s.sinkEndpoint, s.staging, RESTORE),
      env: pgEnvironment(s.sinkEndpoint, job.jobId),
      secrets,
      onOutput: quiet,
    };
    await runPipe(source, sink, job.signal);
    return;
  }
  const tempDir = await toolTempDir(services);
  const client = (tool: { name: string }) => (tool.name.startsWith('mariadb') ? 'mariadb' : 'mysql');
  // Each tool's password in its own option file, in a private folder removed as soon as the run ends.
  await withMysqlOptionFile(tempDir, s.sourceEndpoint, client(s.dumpTool), (sourceFile) =>
    withMysqlOptionFile(tempDir, s.sinkEndpoint, client(s.loadTool), (sinkFile) =>
      runPipe(
        {
          command: s.dumpTool.path,
          args: dumpArgs(engine, s.sourceEndpoint, s.database, options, s.dumpTool, sourceFile),
          env: {},
          secrets,
          onOutput: quiet,
        },
        {
          command: s.loadTool.path,
          args: mysqlRestoreArgs(sinkFile, s.staging, RESTORE),
          env: {},
          secrets,
          onOutput: quiet,
        },
        job.signal,
      ),
    ),
  );
}
