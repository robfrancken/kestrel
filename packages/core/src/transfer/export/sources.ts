import {
  suiteError,
  type CellValue,
  type EngineId,
  type ExportSource,
  type FilterGroup,
  type ObjectRef,
  type SortSpec,
} from '@suite/contracts';
import type { Dialect, MaybePromise } from '@suite/driver-api';

import { jobSessionKey } from '#core/jobs';
import { runtimeInternals } from '#core/runtime/internals';
import { checkAppReads, summaries } from '#core/runtime/table/statements';
import type { CoreServices, JobHandle } from '#core/services';
import { classifyFor, closeSessionOnAbort, jobSession, throwIfCancelled } from '../common';
import { resultInsertColumns, tableInsertColumns, type InsertColumn } from '../insert-columns';

// Where exported rows come from (WP 2.5 item 2): a table (Dialect.select with filters and sort, no limit), a query
// streamed straight from the driver, or an existing result read back through ResultStore.iterate.

/**
 * Rows per driver batch. Each batch is a round trip to the server with a fixed cost of tens of milliseconds over TCP,
 * so exports read large batches (PERF-8: ≥ 50,000 rows/s).
 */
export const DRIVER_BATCH_ROWS = 10_000;
/**
 * About the most a sink gets in one call (the coordinator's decision on the review of #374): a driver batch of wide rows
 * is cut into slices of about this many bytes, the event loop let in between. The driver API takes a batch in rows
 * only, so this bounds what reaches the sink at once, not the batch the driver holds.
 */
export const BATCH_MAX_BYTES = 16 * 1024 * 1024;

/** A cell's size, roughly: its text's length, and a few bytes for anything else. */
function approxBytes(value: CellValue): number {
  if (value === null || typeof value !== 'object') return typeof value === 'string' ? value.length : 8;
  switch (value.$t) {
    case 'binary':
      return value.hex.length;
    case 'bytes':
      return value.base64.length;
    case 'large':
      return value.preview.length;
    case 'array':
      return value.v.reduce((total: number, cell) => total + approxBytes(cell), 8);
    default:
      return value.v.length + 16;
  }
}

/** `rows` in order, cut into slices of about BATCH_MAX_BYTES; a row past it is a slice of its own. */
export function slicesOf(rows: CellValue[][]): CellValue[][][] {
  const slices: CellValue[][][] = [];
  let slice: CellValue[][] = [];
  let bytes = 0;
  for (const row of rows) {
    const size = row.reduce((total: number, cell) => total + approxBytes(cell), 0);
    if (slice.length > 0 && bytes + size > BATCH_MAX_BYTES) {
      slices.push(slice);
      slice = [];
      bytes = 0;
    }
    slice.push(row);
    bytes += size;
  }
  if (slice.length > 0) slices.push(slice);
  return slices;
}

const tick = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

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
   * The columns a SQL INSERT writes for rows with these column `names` (ROB-112): never a generated one, and an
   * editable result's columns into the table columns they were read from.
   */
  insertColumns(names: string[]): Promise<InsertColumn[]>;
  feed(job: JobHandle, sink: RowSink): Promise<void>;
}

/** Runs one read statement on the job's session, written by `sqlFor` with its dialect, handing its rows to `sink`. */
async function stream(
  services: CoreServices,
  connectionId: string,
  database: string | null,
  sqlFor: (dialect: Dialect) => MaybePromise<string>,
  job: JobHandle,
  sink: RowSink,
): Promise<void> {
  const session = await jobSession(services, connectionId, job, database);
  // A table's SELECT writes its filters' literals as this session reads them (ROB-96), and the gate sees exactly that
  // text: the app origin lets reads through and nothing else (ROB-100).
  const dialect = session.dialect();
  const sql = await sqlFor(dialect);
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
    if (!rows) return;
    const slices = slicesOf(rows);
    for (const [n, slice] of slices.entries()) {
      if (n > 0) await tick();
      await sink.rows(slice);
    }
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

async function tableUnit(
  services: CoreServices,
  ref: ObjectRef,
  source: { filters: FilterGroup | null; sort: SortSpec[] },
): Promise<ExportUnit> {
  const select = (dialect: Dialect): MaybePromise<string> =>
    dialect.select({
      ref,
      columns: null,
      filters: source.filters,
      sort: source.sort,
      limit: NO_LIMIT,
      offset: 0,
    });
  // Built now so a bad filter fails before the job starts; the job writes it again for its own session.
  await select(services.connections.dialect(ref.connectionId));
  return {
    connectionId: ref.connectionId,
    engine: engineOf(services, ref.connectionId),
    tableName: ref.name,
    total: null,
    ddl: () => runtimeInternals(services).schema.ddl(ref),
    insertColumns: (names) => tableInsertColumns(services, ref, names),
    feed: (job, sink) => stream(services, ref.connectionId, ref.database, select, job, sink),
  };
}

/**
 * The units a source exports, checked before the job starts: the tables' SQL is built, a query must be one
 * statement that only reads (through the safety gate), and a result must exist.
 */
export async function resolveSource(services: CoreServices, source: ExportSource): Promise<ExportUnit[]> {
  switch (source.kind) {
    case 'table':
      return [await tableUnit(services, source.ref, source)];
    case 'tables':
      if (source.refs.length === 0) throw suiteError('INVALID_INPUT', 'Choose at least one table to export');
      return Promise.all(source.refs.map((ref) => tableUnit(services, ref, { filters: null, sort: [] })));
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
          insertColumns: (names) => Promise.resolve(names.map((name, index) => ({ index, name }))),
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
          insertColumns: () =>
            resultInsertColumns(services, source.resultId, {
              indices: info.columns.map((_, index) => index),
              intoTable: info.editable !== null,
            }),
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
