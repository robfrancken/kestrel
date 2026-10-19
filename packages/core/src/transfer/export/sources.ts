import {
  suiteError,
  type CellValue,
  type EngineId,
  type ExportSource,
  type FilterGroup,
  type ObjectRef,
  type SortSpec,
} from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { jobSessionKey } from '#core/jobs';
import { runtimeInternals } from '#core/runtime/internals';
import { checkAppReads, summaries } from '#core/runtime/table/statements';
import type { CoreServices, JobHandle, OriginPort } from '#core/services';
import { classifyFor, closeSessionOnAbort, ensureOpen, jobSession, throwIfCancelled } from '../common';

// Where exported rows come from (WP 2.5 item 2): a table (Dialect.select with filters and sort, no limit), a query
// streamed straight from the driver, or an existing result read back through ResultStore.iterate.

/**
 * Rows per driver batch. Each batch is a round trip to the server with a fixed cost of tens of milliseconds over TCP,
 * so exports read large batches (PERF-8: ≥ 50,000 rows/s).
 */
export const DRIVER_BATCH_ROWS = 10_000;
/** Rows per result-store read. */
export const RESULT_BATCH_ROWS = 2000;
/** A limit no table reaches: Dialect.select always writes one, and exports read every row. */
const NO_LIMIT = Number.MAX_SAFE_INTEGER;

/** The engine of an open connection, whose sessions read a table's or a query's rows. */
const engineOf = (services: CoreServices, connectionId: string): EngineId | null =>
  services.connections.info(connectionId)?.engine ?? null;

export interface RowSink {
  /** Called once, before any rows. */
  columns(names: string[]): Promise<void>;
  rows(rows: CellValue[][]): Promise<void>;
}

/** One output file's worth of rows. */
export interface ExportUnit {
  /** Connection the rows come from; null for a result whose connection isn't known. */
  connectionId: string | null;
  /** The engine the rows come from, which SQL is written for; null for a result whose engine isn't known. */
  engine: EngineId | null;
  /** The default table name for SQL INSERTs. */
  tableName: string;
  /** Row count when known up front. */
  total: number | null;
  /** The table's DDL, for `sqlIncludeCreate`; null when the source isn't a table. */
  ddl(): Promise<string | null>;
  /**
   * The generated columns of the table the rows come from, which SQL INSERTs leave out: they take no value, and MySQL,
   * Postgres and SQLite refuse one (ROB-112). None when the rows don't come from a table.
   */
  generatedColumns(): Promise<string[]>;
  feed(job: JobHandle, sink: RowSink): Promise<void>;
}

/** Runs one read statement on the job's session, written by `sqlFor` with its dialect, handing its rows to `sink`. */
async function stream(
  services: CoreServices,
  connectionId: string,
  database: string | null,
  sqlFor: (dialect: Dialect) => string,
  job: JobHandle,
  sink: RowSink,
): Promise<void> {
  const session = await jobSession(services, connectionId, job, database);
  // A table's SELECT writes its filters' literals as this session reads them (ROB-96), and the gate sees exactly that
  // text: the app origin lets reads through and nothing else (ROB-100).
  const dialect = session.dialect();
  const sql = sqlFor(dialect);
  await checkAppReads(
    services.safety,
    connectionId,
    jobSessionKey(job.jobId),
    summaries([sql], dialect.sqlToolsDialect),
  );
  const release = closeSessionOnAbort(services, connectionId, job);
  // The driver reports the columns synchronously; they go to the sink with the first rows (or after the last
  // statement, for no rows), so no sink promise is ever left unawaited. A sink failure is rethrown as itself, not as
  // whatever the driver makes of an error thrown from its callback.
  let names: string[] | null = null;
  let columnsSent = false;
  // A holder, so the type isn't narrowed by the assignment in the callback.
  const failed: { sink: { error: unknown } | null } = { sink: null };
  const deliver = async (rows: CellValue[][] | null): Promise<void> => {
    if (!columnsSent && names) {
      columnsSent = true;
      await sink.columns(names);
    }
    if (rows) await sink.rows(rows);
  };
  try {
    throwIfCancelled(job.signal);
    try {
      await session.execute(sql, {
        origin: 'app',
        signal: job.signal,
        batchSize: DRIVER_BATCH_ROWS,
        onColumns: (meta) => {
          names = meta.map((c) => c.name);
        },
        onRows: async (rows) => {
          throwIfCancelled(job.signal);
          try {
            await deliver(rows);
          } catch (error) {
            failed.sink = { error };
            throw error;
          }
        },
      });
    } catch (error) {
      throw failed.sink ? failed.sink.error : error;
    }
    throwIfCancelled(job.signal);
    await deliver(null);
  } finally {
    release();
  }
}

/** The generated columns of `ref`; none for a view or any other object that isn't a table. */
async function generatedOf(services: CoreServices, ref: ObjectRef): Promise<string[]> {
  if (ref.kind !== 'table') return [];
  const { columns } = await services.connections.structure(ref);
  return columns.filter((c) => c.generated !== null).map((c) => c.name);
}

function tableUnit(
  services: CoreServices,
  ref: ObjectRef,
  source: { filters: FilterGroup | null; sort: SortSpec[] },
): ExportUnit {
  const select = (dialect: Dialect): string =>
    dialect.select({
      ref,
      columns: null,
      filters: source.filters,
      sort: source.sort,
      limit: NO_LIMIT,
      offset: 0,
    });
  // Built now so a bad filter fails before the job starts; the job writes it again for its own session.
  select(services.connections.dialect(ref.connectionId));
  return {
    connectionId: ref.connectionId,
    engine: engineOf(services, ref.connectionId),
    tableName: ref.name,
    total: null,
    ddl: () => runtimeInternals(services).schema.ddl(ref),
    generatedColumns: () => generatedOf(services, ref),
    feed: (job, sink) => stream(services, ref.connectionId, ref.database, select, job, sink),
  };
}

/**
 * The units a source exports, checked before the job starts: the tables' SQL is built, a query must be one
 * statement that only reads (through the safety gate), and a result must exist. `origin` opens the connection of an
 * editable result's table, whose generated columns its INSERTs leave out.
 */
export async function resolveSource(
  services: CoreServices,
  source: ExportSource,
  origin: OriginPort,
): Promise<ExportUnit[]> {
  switch (source.kind) {
    case 'table':
      return [tableUnit(services, source.ref, source)];
    case 'tables':
      if (source.refs.length === 0) throw suiteError('INVALID_INPUT', 'Choose at least one table to export');
      return source.refs.map((ref) => tableUnit(services, ref, { filters: null, sort: [] }));
    case 'query': {
      const { connectionId, database, sql } = source;
      const statements = classifyFor(services, connectionId, sql);
      if (statements.length !== 1) throw suiteError('INVALID_INPUT', 'Export runs exactly one query');
      // Exports only read: the gate's `app` origin rejects anything else with READ_ONLY_VIOLATION.
      await services.safety.check({ connectionId, sessionKey: 'meta', statements, origin: 'app' });
      return [
        {
          connectionId,
          engine: engineOf(services, connectionId),
          tableName: 'result',
          total: null,
          ddl: () => Promise.resolve(null),
          generatedColumns: () => Promise.resolve([]),
          feed: (job, sink) => stream(services, connectionId, database, () => sql, job, sink),
        },
      ];
    }
    case 'result': {
      const info = services.results.info(source.resultId);
      const from = services.results.sourceOf(source.resultId);
      return [
        {
          connectionId: from?.connectionId ?? null,
          engine: from?.engine ?? null,
          tableName: info.editable?.table.name ?? 'result',
          total: info.complete ? info.rowCount : null,
          ddl: () => Promise.resolve(null),
          async generatedColumns() {
            // An editable result's INSERTs go into its table. A connection deleted since can't say which columns are
            // generated, so every column is written.
            const table = info.editable?.table;
            if (!table || !services.store.connections.get(table.connectionId)) return [];
            await ensureOpen(services, table.connectionId, origin);
            return generatedOf(services, table);
          },
          async feed(job, sink) {
            await sink.columns(info.columns.map((c) => c.name));
            for await (const rows of services.results.iterate(source.resultId, RESULT_BATCH_ROWS)) {
              throwIfCancelled(job.signal);
              await sink.rows(rows);
            }
          },
        },
      ];
    }
  }
}
