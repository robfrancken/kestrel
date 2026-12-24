import { createHash } from 'node:crypto';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import {
  suiteError,
  isSuiteError,
  toPlainSuiteError,
  type ConfirmationRequired,
  type CsvImportOptions,
  type ImportTarget,
  type ObjectRef,
  type StatementSummary,
  type SuiteError,
  type TableDefinition,
} from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import { classify } from '@suite/sql-tools';

import { transactionsOff } from '#core/runtime/capabilities';
import { runtimeInternals } from '#core/runtime/internals';
import type { CoreServices, InternalSessionKey, JobHandle, ManagedSession, OriginPort } from '#core/services';
import { ensureOpen, jobSession, plural, throwIfCancelled } from '../common';
import { createExportFormatter } from '../export/writer';
import { createTempFileWriter, removeQuietly, type TempFileWriter } from '../io';
import { readCsv } from './parse';
import { readLayout } from './preview';

// transfer.importCsv (WP 2.5 item 3): into an existing table through a column mapping, or a new table created first
// through `structure`; gated with origin `import`; batched multi-row INSERTs capped by statement size, optionally in
// one transaction; `onError: 'abort'` rolls back, `'skip'` writes the bad rows to `<file>.errors.csv`. Without a
// transaction, a stop names the bad row's line and how many rows before it stay in the table (hunt 8 F8).

/** The largest INSERT the import sends, in characters (well under every engine's packet and statement limits). */
export const MAX_STATEMENT_CHARS = 1024 * 1024;

export interface ImportParams {
  filePath: string;
  target: ImportTarget;
  mapping: { source: number; target: string }[];
  options: CsvImportOptions;
  confirmationToken?: string;
}

const run = (signal: AbortSignal) => ({
  origin: 'import' as const,
  signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

/** The one connection the window has open, for a new table (its target names no connection). */
function connectionOfWindow(services: CoreServices, origin: OriginPort): string {
  const internals = runtimeInternals(services);
  const open = services.store.connections
    .list()
    .map((c) => c.id)
    .filter((id) => {
      if (!services.connections.info(id)) return false;
      try {
        return internals.connections.ready(id).origins.has(origin.id);
      } catch {
        return false;
      }
    });
  if (open.length !== 1)
    throw suiteError(
      'INVALID_INPUT',
      open.length === 0
        ? 'Open the connection to import into'
        : 'Several connections are open in this window',
    );
  return open[0]!;
}

/** Engines that store booleans as integers: true/false become 1/0 in boolean-like columns. */
const NUMERIC_BOOLEANS = new Set(['mysql', 'mariadb', 'sqlite']);
const BOOLEAN_TYPE = /^(bool|boolean|tinyint\(1\)|bit|bit\(1\))$/i;

interface Plan {
  connectionId: string;
  database: string | null;
  ref: ObjectRef;
  /** DDL to run first (a new table), as the gate saw it. */
  create: string[];
  /** The new table: the job writes its DDL again for its own session. */
  table: TableDefinition | null;
  /** Target column names, in mapping order, and which take numeric booleans. */
  columns: string[];
  numericBoolean: boolean[];
  /** The connection's dialect; the job writes literals with its own session's (ROB-96). */
  dialect: Dialect;
}

/** A new table's DDL as `dialect` writes it; none for an existing table. */
const createSql = async (dialect: Dialect, table: TableDefinition | null): Promise<string[]> =>
  table ? (await dialect.structure({ kind: 'createTable', table }, null)).statements : [];

async function planImport(services: CoreServices, params: ImportParams, origin: OriginPort): Promise<Plan> {
  const { target, mapping } = params;
  if (mapping.length === 0) throw suiteError('INVALID_INPUT', 'Map at least one column');
  if (new Set(mapping.map((m) => m.target)).size !== mapping.length)
    throw suiteError('INVALID_INPUT', 'Each table column can take one CSV column only');
  let connectionId: string;
  let ref: ObjectRef;
  let types: Map<string, string>;
  let table: TableDefinition | null = null;
  if (target.kind === 'existing') {
    connectionId = target.ref.connectionId;
    await ensureOpen(services, connectionId, origin);
    ref = target.ref;
    const structure = await services.connections.structure(ref);
    types = new Map(structure.columns.map((c) => [c.name, c.dataType]));
  } else {
    connectionId = target.connectionId ?? connectionOfWindow(services, origin);
    if (target.connectionId) await ensureOpen(services, connectionId, origin);
    table = target.table;
    ref = { connectionId, database: table.database, schema: table.schema, name: table.name, kind: 'table' };
    types = new Map(table.columns.map((c) => [c.name, c.dataType]));
  }
  for (const m of mapping)
    if (!types.has(m.target)) throw suiteError('INVALID_INPUT', `${ref.name} has no column ${m.target}`);
  const dialect = services.connections.dialect(connectionId);
  const engine = dialect.engine;
  return {
    connectionId,
    database: ref.database,
    ref,
    create: await createSql(dialect, table),
    table,
    columns: mapping.map((m) => m.target),
    numericBoolean: mapping.map(
      (m) => NUMERIC_BOOLEANS.has(engine) && BOOLEAN_TYPE.test(types.get(m.target) ?? ''),
    ),
    dialect,
  };
}

function summaries(plan: Plan, sqls: string[]): StatementSummary[] {
  return sqls.map((sql, index) => ({
    index,
    sql,
    start: 0,
    end: sql.length,
    classification: classify(sql, plan.dialect.sqlToolsDialect),
  }));
}

function insertPrefix(plan: Plan): string {
  return `INSERT INTO ${plan.dialect.qualify(plan.ref)} (${plan.columns.map((c) => plan.dialect.quoteIdentifier(c)).join(', ')}) VALUES`;
}

/**
 * Refuses skipping bad rows inside one transaction on an engine without savepoints (Amazon Redshift, WP 5.6 plan
 * §2.6): each bad row's savepoint keeps the transaction going, and without one the first bad row would end it.
 */
function refuseWithoutSavepoints(
  services: CoreServices,
  connectionId: string,
  options: CsvImportOptions,
): void {
  if (options.onError !== 'skip' || !options.useTransaction) return;
  const info = services.connections.info(connectionId);
  if (info?.capabilities.savepoints !== false) return;
  const engine = services.drivers.get(info.engine).info.displayName;
  throw suiteError(
    'INVALID_INPUT',
    `${engine} has no savepoints, so bad rows can't be skipped inside one transaction. Import without a transaction, or stop at the first bad row.`,
  );
}

/**
 * Refuses "one transaction" on an engine without transactions (ClickHouse, WP 5.5 plan §2.12), before the file is read:
 * the import couldn't be undone as a whole.
 */
function refuseWithoutTransactions(services: CoreServices, params: ImportParams, origin: OriginPort): void {
  if (!params.options.useTransaction) return;
  const { target } = params;
  const connectionId =
    target.kind === 'existing'
      ? target.ref.connectionId
      : (target.connectionId ?? connectionOfWindow(services, origin));
  const config = services.store.connections.get(connectionId);
  if (!config) return;
  const driver = services.drivers.get(config.engine).info;
  if (!transactionsOff(driver.capabilities)) return;
  throw suiteError(
    'INVALID_INPUT',
    `${driver.displayName} has no transactions, so an import can't be undone as a whole. Import without a transaction.`,
  );
}

/** The gate's session key: bound to the file, so a token confirms an import of this file only. */
const gateKey = (filePath: string): InternalSessionKey =>
  `job:import:${createHash('sha256').update(path.resolve(filePath)).digest('hex').slice(0, 16)}`;

interface BadRow {
  line: number;
  error: string;
  raw: string[];
}

/** Checks the request and the safety gate, then starts the import job. */
export async function startImportCsv(
  services: CoreServices,
  params: ImportParams,
  origin: OriginPort,
): Promise<{ jobId: string } | ConfirmationRequired> {
  const { options, filePath } = params;
  refuseWithoutTransactions(services, params, origin);
  const layout = await readLayout(filePath, options, 21);
  for (const m of params.mapping)
    if (m.source >= layout.columns.length)
      throw suiteError('INVALID_INPUT', `The file has no column ${m.source + 1}`);
  const plan = await planImport(services, params, origin);
  refuseWithoutSavepoints(services, plan.connectionId, options);
  const prefix = insertPrefix(plan);
  const statements = summaries(plan, [...plan.create, `${prefix} (…)`]);
  const gate = await services.safety.check({
    connectionId: plan.connectionId,
    sessionKey: gateKey(filePath),
    statements,
    origin: 'import',
    ...(params.confirmationToken === undefined ? {} : { confirmationToken: params.confirmationToken }),
  });
  if ('status' in gate) return gate;

  const width = layout.columns.length;
  const info = services.jobs.start(
    'importCsv',
    { connectionId: plan.connectionId, title: `Import ${path.basename(filePath)}`, origin },
    async (job) => {
      const session = await jobSession(services, plan.connectionId, job, plan.database);
      // The DDL the gate saw, written again as the job's session reads literals (ROB-96). When that session reads
      // them differently from meta, the gate never saw the text that would run, so nothing runs (ROB-100).
      const create = await createSql(session.dialect(), plan.table);
      if (!isDeepStrictEqual(create, plan.create))
        throw suiteError('QUERY_ERROR', "The connection's settings changed after the import was checked", {
          hint: 'Start the import again.',
          retryable: true,
        });
      for (const sql of create) await session.execute(sql, run(job.signal));
      if (plan.create.length > 0) runtimeInternals(services).invalidate(plan.connectionId);
      return importRows(services, session, plan, prefix, params, layout.header, width, job);
    },
  );
  return { jobId: info.jobId };
}

async function importRows(
  services: CoreServices,
  session: ManagedSession,
  plan: Plan,
  prefix: string,
  params: ImportParams,
  header: boolean,
  width: number,
  job: JobHandle,
): Promise<{ summary: string }> {
  const { options, mapping, filePath } = params;
  const exec = (sql: string) => session.execute(sql, run(job.signal));
  const transaction = options.useTransaction;
  const skip = options.onError === 'skip';
  const { format } = await readLayout(filePath, options, 1);
  const reader = readCsv(filePath, format, options);
  const errorsFile = `${filePath}.errors.csv`;
  const bad = createErrorsLog(errorsFile, width, header ? await columnNames(filePath, options) : null);
  let imported = 0;
  let read = 0;
  let batch: { tuple: string; row: { line: number; raw: string[] } }[] = [];
  let batchChars = 0;

  const tupleOf = (values: (string | null)[]): string =>
    `(${mapping
      .map((m, i) => {
        let value = values[m.source] ?? null;
        if (value !== null && plan.numericBoolean[i]) {
          if (/^true$/i.test(value)) value = '1';
          else if (/^false$/i.test(value)) value = '0';
        }
        return session.dialect().literal(value);
      })
      .join(', ')})`;

  const message = (error: unknown): string =>
    isSuiteError(error) ? error.message : 'The row could not be inserted';

  const asError = (error: unknown): Error => (error instanceof Error ? error : new Error(String(error)));

  /** Runs `sql`, inside a savepoint when a failure must not end the transaction; resolves with its error, if any. */
  async function attempt(sql: string): Promise<Error | null> {
    if (!(skip && transaction)) {
      try {
        await exec(sql);
        return null;
      } catch (error) {
        return asError(error);
      }
    }
    await exec('SAVEPOINT suite_import');
    try {
      await exec(sql);
      await exec('RELEASE SAVEPOINT suite_import');
      return null;
    } catch (error) {
      await exec('ROLLBACK TO SAVEPOINT suite_import');
      await exec('RELEASE SAVEPOINT suite_import');
      return asError(error);
    }
  }

  async function flush(): Promise<void> {
    if (batch.length === 0) return;
    const rows = batch;
    batch = [];
    batchChars = 0;
    throwIfCancelled(job.signal);
    const failed = await attempt(`${prefix} ${rows.map((r) => r.tuple).join(', ')}`);
    if (failed === null) imported += rows.length;
    else if (!isSuiteError(failed) || failed.code === 'CANCELLED' || (!skip && transaction)) throw failed;
    else
      // Find the bad rows one by one: each one skipped, or the first one stopping an import without a transaction.
      for (const row of rows) {
        throwIfCancelled(job.signal);
        const error = await attempt(`${prefix} ${row.tuple}`);
        if (error === null) imported++;
        else if (skip) bad.add({ line: row.row.line, error: message(error), raw: row.row.raw });
        else throw atLine(row.row.line, error);
      }
    await bad.drain();
    job.progress({ processed: read, unit: 'rows' });
  }

  if (transaction) await exec('BEGIN');
  try {
    let first = true;
    for await (const record of reader.records) {
      if (first && header) {
        first = false;
        continue;
      }
      first = false;
      throwIfCancelled(job.signal);
      read++;
      if (record.raw.length !== width) {
        const error = `Expected ${width} columns, found ${record.raw.length}`;
        if (!skip) throw suiteError('INVALID_INPUT', `Line ${record.line}: ${error}`);
        bad.add({ line: record.line, error, raw: record.raw });
        continue;
      }
      const tuple = tupleOf(record.values);
      if (batch.length > 0 && batchChars + tuple.length + 2 > MAX_STATEMENT_CHARS - prefix.length)
        await flush();
      batch.push({ tuple, row: { line: record.line, raw: record.raw } });
      batchChars += tuple.length + 2;
      if (batch.length >= options.batchRows) await flush();
    }
    await flush();
    await bad.drain();
    if (transaction) await exec('COMMIT');
  } catch (error) {
    reader.close();
    await bad.abort();
    if (!transaction) throw stoppedAfter(error, imported, plan.ref.name, !skip);
    await exec('ROLLBACK').catch(() => undefined);
    throw error;
  }
  job.progress({ processed: read, total: read, unit: 'rows' });

  const skipped = await bad.finish();
  if (skipped === 0) return { summary: `${plural(imported, 'row')} imported into ${plan.ref.name}` };
  return {
    summary: `${plural(imported, 'row')} imported into ${plan.ref.name}, ${skipped} skipped (see ${path.basename(errorsFile)})`,
  };
}

/** `error` with the file line it happened on; a cancel or an error from outside the core as it is. */
function atLine(line: number, error: Error): Error {
  if (!isSuiteError(error) || error.code === 'CANCELLED') return error;
  return withMessage(error, `Line ${line}: ${error.message}`);
}

/**
 * `error` saying how many rows went in before it: without a transaction they stay in `table`. They are the first rows
 * of the file unless bad rows were skipped among them.
 */
function stoppedAfter(error: unknown, imported: number, table: string, first: boolean): unknown {
  if (!isSuiteError(error) || error.code === 'CANCELLED') return error;
  const rows = first
    ? `The first ${imported === 1 ? 'row' : plural(imported, 'row')}`
    : plural(imported, 'row');
  const kept =
    imported === 0
      ? 'No rows were imported.'
      : imported === 1
        ? `${rows} was already imported into ${table} and stays there.`
        : `${rows} were already imported into ${table} and stay there.`;
  const sentence = /[.!?]$/.test(error.message) ? error.message : `${error.message}.`;
  return withMessage(error, `${sentence} ${kept}`);
}

function withMessage(error: SuiteError, message: string): Error {
  const { code, ...extras } = toPlainSuiteError(error);
  return suiteError(code, message, extras);
}

async function columnNames(filePath: string, options: CsvImportOptions): Promise<string[]> {
  return (await readLayout(filePath, options, 1)).columns;
}

interface ErrorsLog {
  add(row: BadRow): void;
  /** Writes the rows added since the last drain, in line order. */
  drain(): Promise<void>;
  /** Commits the file (or removes a stale one when nothing went wrong); resolves with the rows written. */
  finish(): Promise<number>;
  /** Removes the partial file. */
  abort(): Promise<void>;
}

/**
 * `<file>.errors.csv`: the line, the error, then the row's fields as read. Bad rows are written as each batch settles,
 * so a file full of them never sits in memory; the file is created with the first one.
 */
function createErrorsLog(file: string, width: number, names: string[] | null): ErrorsLog {
  const columns = ['line', 'error', ...(names ?? Array.from({ length: width }, (_, i) => `column${i + 1}`))];
  const formatter = createExportFormatter('csv', { nullText: '' }, { columns, tableName: 'errors' });
  let writer: TempFileWriter | null = null;
  let pending: BadRow[] = [];
  let written = 0;
  return {
    add: (row) => pending.push(row),
    async drain() {
      if (pending.length === 0) return;
      const rows = pending.sort((a, b) => a.line - b.line);
      pending = [];
      if (!writer) {
        writer = await createTempFileWriter(file);
        await writer.write(formatter.begin());
      }
      await writer.write(formatter.rows(rows.map((b) => [b.line, b.error, ...b.raw])));
      written += rows.length;
    },
    async finish() {
      if (!writer) {
        await removeQuietly(file);
        return 0;
      }
      await writer.write(formatter.end());
      await writer.commit();
      return written;
    },
    async abort() {
      await writer?.abort();
    },
  };
}
