import { suiteError, type CellValue } from '@suite/contracts';
import type {
  DriverSession,
  ConnectParams,
  ExecuteOptions,
  ExecuteResult,
  Introspector,
  ServerInfo,
} from '@suite/driver-api';
import { classify, tokenize } from '@suite/sql-tools';
import {
  ResultReturnType,
  StatementType,
  version as duckdbVersion,
  type DuckDBConnection,
  type DuckDBResult,
  type DuckDBValue,
  type Json,
} from '@duckdb/node-api';

import { bindValues } from './bind';
import { quoteIdentifier } from './dialect/quote';
import { duckdbError } from './errors';
import { acquireInstance, type InstanceLease } from './instances';
import { DuckdbIntrospector } from './introspector';
import { callIn, refusedCallIn, SEQUENCE_CALLS } from './refused';
import { targetOf } from './target';
import { cellOf, columnMetaOf } from './values';

// One DuckDB session (WP 5.4 plan §2.7): a connection on the process's instance for the file (instances.ts). DuckDB's
// binding is asynchronous, so it runs on the core's thread; cancel and the statement timeout interrupt it.

/** The statement types a read-only session may run (with sql-tools' classification as a second check). */
const READ_ONLY_TYPES = new Set<StatementType>([
  StatementType.SELECT,
  StatementType.EXPLAIN,
  StatementType.TRANSACTION,
  StatementType.VARIABLE_SET,
  StatementType.SET,
]);
const READ_ONLY_KINDS = new Set(['read', 'transaction', 'session']);
/** The statements that change rows: with RETURNING they answer the rows, each one a row changed. */
const ROW_CHANGES = new Set<StatementType>([
  StatementType.INSERT,
  StatementType.UPDATE,
  StatementType.DELETE,
]);

const significant = (sql: string) =>
  tokenize(sql, 'duckdb').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');

/** UNSUPPORTED for a statement that calls a refused function (refused.ts), or sets a setting for every session. */
function refuseStatement(sql: string): void {
  const called = refusedCallIn(sql);
  if (called !== null)
    throw suiteError(
      'UNSUPPORTED',
      `DuckDB's ${called}() isn't allowed here: it changes the whole database, prints outside this session, or runs SQL from text.`,
    );
  const [first, second] = significant(sql).map((t) => t.text.toUpperCase());
  if ((first === 'SET' || first === 'RESET') && second === 'GLOBAL')
    throw suiteError(
      'UNSUPPORTED',
      'Settings here are per session: SET GLOBAL would change every session on this database.',
      {
        hint: 'Leave out GLOBAL.',
      },
    );
}

/**
 * QUERY_ERROR for text DuckDB reads as several statements. A PIVOT without an IN list is one statement to the safety
 * gate, but DuckDB first runs a statement of its own that lists the values, which no check here can see, so it is
 * refused too, with the fix (WP 5.4, review of #253).
 */
function severalStatements(sql: string): Error {
  const pivot = significant(sql).some(
    (t) => (t.type === 'keyword' || t.type === 'identifier') && t.text.toUpperCase() === 'PIVOT',
  );
  return suiteError('QUERY_ERROR', 'Run one statement at a time', {
    hint: pivot
      ? "DuckDB runs a PIVOT without an IN list as two statements. List its values: PIVOT t ON col IN ('a', 'b')."
      : 'DuckDB read this text as more than one statement.',
  });
}

/** The statement's first keyword, or two for CREATE, DROP and ALTER (`CREATE TABLE`). */
function commandOf(sql: string): string | null {
  const words = significant(sql)
    .filter((t) => t.type === 'keyword' || t.type === 'identifier')
    .map((t) => t.text.toUpperCase());
  const [first, second] = words;
  if (!first) return null;
  if ((first === 'CREATE' || first === 'DROP' || first === 'ALTER') && second) {
    const rest = words
      .slice(1)
      .filter((w) => w !== 'OR' && w !== 'REPLACE' && w !== 'TEMP' && w !== 'TEMPORARY');
    return `${first} ${rest[0] ?? second}`;
  }
  return first;
}

const cancelled = () => suiteError('CANCELLED', 'The statement was cancelled');
const closedError = () => suiteError('CONNECTION_LOST', 'The DuckDB session is closed');

/** Thrown around a failure of the caller's `onRows`, so it passes on unchanged. */
class ConsumerFailure extends Error {
  constructor(readonly error: unknown) {
    super('onRows failed');
  }
}

/** '1.5.6' (from 'v1.5.6') → 1005006. */
export function versionNumber(version: string): number | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? Number(match[1]) * 1_000_000 + Number(match[2]) * 1000 + Number(match[3]) : null;
}

export class DuckdbSession implements DriverSession {
  readonly server: ServerInfo;
  readonly backendId = null;
  readonly introspector: Introspector;
  private state: 'idle' | 'active' | 'failed' = 'idle';
  private closed = false;
  /**
   * The statements and catalog queries in flight, which `close` stops and waits for before it closes the connection:
   * closing it under DuckDB's runAndReadAll deadlocks a libuv thread for good (review of #253).
   */
  private readonly inFlight = new Set<Promise<unknown>>();
  /** Settles when the session closes, so a statement stops waiting for a consumer that never takes its rows. */
  private readonly closing: Promise<void>;
  private markClosed = (): void => undefined;

  constructor(
    private readonly lease: InstanceLease,
    private readonly connection: DuckDBConnection,
    private readonly readOnly: boolean,
    private readonly timeoutMs: number | null,
  ) {
    this.closing = new Promise((resolve) => {
      this.markClosed = resolve;
    });
    const version = duckdbVersion().replace(/^v/, '');
    this.server = { version: `DuckDB ${version}`, versionNumber: versionNumber(version), flavor: null };
    this.introspector = new DuckdbIntrospector((sql, params) => this.run(sql, params));
  }

  /** Stops whatever runs on this connection. */
  interrupt(): void {
    this.connection.interrupt();
  }

  /** `work`, tracked until it settles, so `close` can stop it and wait. */
  private tracked<T>(work: Promise<T>): Promise<T> {
    this.inFlight.add(work);
    const settled = () => this.inFlight.delete(work);
    work.then(settled, settled);
    return work;
  }

  /** A catalog query's rows, JSON-shaped (introspector.ts). CONNECTION_LOST once the session is closed. */
  run(sql: string, params: DuckDBValue[] = []): Promise<Record<string, Json>[]> {
    if (this.closed) return Promise.reject(closedError());
    return this.tracked(this.runOne(sql, params));
  }

  private async runOne(sql: string, params: DuckDBValue[]): Promise<Record<string, Json>[]> {
    try {
      return (await this.connection.runAndReadAll(sql, params)).getRowObjectsJson();
    } catch (error) {
      if (this.closed) throw closedError();
      throw duckdbError(error, sql);
    }
  }

  execute(sql: string, options: ExecuteOptions): Promise<ExecuteResult> {
    return this.tracked(this.executeOne(sql, options));
  }

  /** CANCELLED when the session closed while the statement was read or prepared: nothing more runs. */
  private stopIfClosed(): void {
    if (this.closed) throw cancelled();
  }

  private async executeOne(sql: string, options: ExecuteOptions): Promise<ExecuteResult> {
    if (this.closed) throw closedError();
    if (options.signal.aborted) throw cancelled();
    refuseStatement(sql);
    if (this.readOnly) this.refuseSequenceCalls(sql);
    let cause: 'cancel' | 'timeout' = 'cancel';
    const onAbort = () => this.interrupt();
    options.signal.addEventListener('abort', onAbort, { once: true });
    const timer =
      this.timeoutMs !== null && this.timeoutMs > 0
        ? setTimeout(() => {
            cause = 'timeout';
            this.interrupt();
          }, this.timeoutMs)
        : null;
    let result: DuckDBResult | null = null;
    try {
      const extracted = await this.connection.extractStatements(sql);
      this.stopIfClosed();
      if (extracted.count !== 1) throw severalStatements(sql);
      const prepared = await extracted.prepare(0);
      const type = prepared.statementType;
      try {
        this.stopIfClosed();
        if (this.readOnly) this.refuseWrite(prepared.statementType, sql);
        const { values, types } = bindValues(options.params);
        if (values.length !== prepared.parameterCount)
          throw suiteError(
            'QUERY_ERROR',
            `The statement has ${prepared.parameterCount} parameters, and ${values.length} values were given`,
          );
        if (values.length > 0) prepared.bind(values, types);
        result = await prepared.stream();
      } finally {
        prepared.destroySync();
      }
      const streamed = await this.stream(result, options);
      this.track(sql);
      const rows = result.returnType === ResultReturnType.QUERY_RESULT;
      return {
        returnedRows: rows,
        rowsAffected:
          result.returnType === ResultReturnType.CHANGED_ROWS
            ? result.rowsChanged
            : rows && ROW_CHANGES.has(type)
              ? streamed
              : null,
        command: commandOf(sql),
        lastInsertId: null,
      };
    } catch (error) {
      if (error instanceof ConsumerFailure) throw error.error;
      if (options.signal.aborted || this.closed) throw cancelled();
      const mapped = duckdbError(error, sql, cause);
      if (
        this.state === 'active' &&
        /transaction is aborted|transaction has been invalidated|invalidated/i.test(mapped.message)
      )
        this.state = 'failed';
      throw mapped;
    } finally {
      result?.closeSync();
      if (timer) clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Sends a result's rows in batches of `batchSize`, each `onRows` awaited, and answers how many it sent. A close stops
   * the wait for a consumer that never settles: the statement ends CANCELLED and its result closes.
   */
  private async stream(result: DuckDBResult, options: ExecuteOptions): Promise<number> {
    if (result.returnType !== ResultReturnType.QUERY_RESULT) return 0;
    const types = result.columnTypes();
    options.onColumns(result.columnNames().map((name, i) => columnMetaOf(name, types[i]!)));
    const size = Math.max(1, options.batchSize);
    let batch: CellValue[][] = [];
    let sent = 0;
    const send = async (rows: CellValue[][]) => {
      const taken = Promise.resolve(options.onRows(rows)).then(
        () => false,
        (error: unknown) => {
          throw new ConsumerFailure(error);
        },
      );
      const closed = await Promise.race([taken, this.closing.then(() => true)]);
      if (closed || options.signal.aborted) throw cancelled();
      sent += rows.length;
    };
    for (;;) {
      const chunk = await result.fetchChunk();
      if (!chunk || chunk.rowCount === 0) break;
      for (const row of chunk.getRows()) {
        batch.push(row.map((value, i) => cellOf(value, types[i]!)));
        if (batch.length === size) {
          await send(batch);
          batch = [];
        }
      }
    }
    if (batch.length > 0) await send(batch);
    return sent;
  }

  /**
   * A read-only session refuses calls that move a sequence, before DuckDB binds them. A view or macro of the file that
   * calls nextval() still moves it: the session can't see into those (README, "Locked down").
   */
  private refuseSequenceCalls(sql: string): void {
    if (callIn(sql, SEQUENCE_CALLS) !== null)
      throw suiteError('READ_ONLY_VIOLATION', 'This connection is read-only: it doesn’t move sequences', {
        hint: 'Change the connection’s safe mode to call nextval().',
      });
  }

  private refuseWrite(type: StatementType, sql: string): void {
    if (READ_ONLY_TYPES.has(type) && READ_ONLY_KINDS.has(classify(sql, 'duckdb').kind)) return;
    throw suiteError('READ_ONLY_VIOLATION', 'This connection is read-only', {
      hint: 'Change the connection’s safe mode to run statements that write.',
    });
  }

  /** The transaction state after a statement succeeded. */
  private track(sql: string): void {
    const word = commandOf(sql);
    if (word === 'BEGIN' || word === 'START') this.state = 'active';
    else if (word === 'COMMIT' || word === 'END' || word === 'ROLLBACK' || word === 'ABORT')
      this.state = 'idle';
  }

  transactionState(): 'idle' | 'active' | 'failed' | 'unknown' {
    return this.state;
  }

  async currentDatabase(): Promise<string | null> {
    const [row] = await this.run('SELECT system.main.current_database() AS name');
    return typeof row?.['name'] === 'string' ? row['name'] : null;
  }

  async currentSchema(): Promise<string | null> {
    const [row] = await this.run('SELECT system.main.current_schema() AS name');
    return typeof row?.['name'] === 'string' ? row['name'] : null;
  }

  async setSchema(name: string): Promise<void> {
    await this.run(`USE ${quoteIdentifier(name)}`);
  }

  isAlive(): boolean {
    return !this.closed;
  }

  /**
   * Stops the statements and catalog queries in flight and waits for them, so none outlives its connection or its
   * instance.
   */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.markClosed();
    if (this.inFlight.size > 0) {
      this.interrupt();
      await Promise.allSettled([...this.inFlight]);
    }
    this.connection.closeSync();
    await this.lease.release();
  }
}

/** Opens a session: the instance for the connection's file (locked down when new), and a connection on it. */
export async function connectDuckdb(params: ConnectParams, signal: AbortSignal): Promise<DuckdbSession> {
  const lease = await acquireInstance(targetOf(params), params.readOnly, signal);
  try {
    const connection = await lease.instance.connect();
    return new DuckdbSession(lease, connection, params.readOnly, params.statementTimeoutMs);
  } catch (error) {
    await lease.release();
    throw duckdbError(error, null);
  }
}
