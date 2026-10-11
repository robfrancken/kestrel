import {
  ftError,
  type CellValue,
  type ExportSource,
  type FilterGroup,
  type ObjectRef,
  type SortSpec,
} from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { runtimeInternals } from '../../runtime/internals';
import type { CoreServices, JobHandle } from '../../services';
import { classifyFor, closeSessionOnAbort, jobSession, throwIfCancelled } from '../common';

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

export interface RowSink {
  /** Called once, before any rows. */
  columns(names: string[]): Promise<void>;
  rows(rows: CellValue[][]): Promise<void>;
}

/** One output file's worth of rows. */
export interface ExportUnit {
  /** Connection the rows come from; null for a result whose connection isn't known. */
  connectionId: string | null;
  /** The default table name for SQL INSERTs. */
  tableName: string;
  /** Row count when known up front. */
  total: number | null;
  /** The table's DDL, for `sqlIncludeCreate`; null when the source isn't a table. */
  ddl(): Promise<string | null>;
  feed(job: JobHandle, sink: RowSink): Promise<void>;
}

/** Runs one read statement on the job's session, handing its rows to `sink`. */
async function stream(
  services: CoreServices,
  connectionId: string,
  database: string | null,
  sql: string,
  job: JobHandle,
  sink: RowSink,
): Promise<void> {
  const session = await jobSession(services, connectionId, job, database);
  const release = closeSessionOnAbort(services, connectionId, job);
  // Set from the driver's callback; a holder, so the type isn't narrowed to null.
  const pending: { columns: Promise<void> | null } = { columns: null };
  try {
    throwIfCancelled(job.signal);
    await session.execute(sql, {
      origin: 'app',
      signal: job.signal,
      batchSize: DRIVER_BATCH_ROWS,
      onColumns: (meta) => {
        pending.columns = sink.columns(meta.map((c) => c.name));
      },
      onRows: async (rows) => {
        throwIfCancelled(job.signal);
        if (pending.columns) await pending.columns;
        await sink.rows(rows);
      },
    });
    throwIfCancelled(job.signal);
    if (pending.columns) await pending.columns;
  } finally {
    release();
  }
}

function tableUnit(
  services: CoreServices,
  ref: ObjectRef,
  source: { filters: FilterGroup | null; sort: SortSpec[] },
): ExportUnit {
  const sql = services.connections
    .dialect(ref.connectionId)
    .select({ ref, columns: null, filters: source.filters, sort: source.sort, limit: NO_LIMIT, offset: 0 });
  return {
    connectionId: ref.connectionId,
    tableName: ref.name,
    total: null,
    ddl: () => runtimeInternals(services).schema.ddl(ref),
    feed: (job, sink) => stream(services, ref.connectionId, ref.database, sql, job, sink),
  };
}

/**
 * The units a source exports, checked before the job starts: the tables' SQL is built, a query must be one
 * statement that only reads (through the safety gate), and a result must exist.
 */
export async function resolveSource(services: CoreServices, source: ExportSource): Promise<ExportUnit[]> {
  switch (source.kind) {
    case 'table':
      return [tableUnit(services, source.ref, source)];
    case 'tables':
      if (source.refs.length === 0) throw ftError('INVALID_INPUT', 'Choose at least one table to export');
      return source.refs.map((ref) => tableUnit(services, ref, { filters: null, sort: [] }));
    case 'query': {
      const { connectionId, database, sql } = source;
      const statements = classifyFor(services, connectionId, sql);
      if (statements.length !== 1) throw ftError('INVALID_INPUT', 'Export runs exactly one query');
      // Exports only read: the gate's `app` origin rejects anything else with READ_ONLY_VIOLATION.
      await services.safety.check({ connectionId, sessionKey: 'meta', statements, origin: 'app' });
      return [
        {
          connectionId,
          tableName: 'result',
          total: null,
          ddl: () => Promise.resolve(null),
          feed: (job, sink) => stream(services, connectionId, database, sql, job, sink),
        },
      ];
    }
    case 'result': {
      const info = services.results.info(source.resultId);
      return [
        {
          connectionId: info.editable?.table.connectionId ?? null,
          tableName: info.editable?.table.name ?? 'result',
          total: info.complete ? info.rowCount : null,
          ddl: () => Promise.resolve(null),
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

/** The dialect for SQL INSERTs, when the source's connection is open. */
export function dialectFor(services: CoreServices, unit: ExportUnit): Dialect | undefined {
  if (unit.connectionId === null) return undefined;
  try {
    return services.connections.dialect(unit.connectionId);
  } catch {
    return undefined;
  }
}
