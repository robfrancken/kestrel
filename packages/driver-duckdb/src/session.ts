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
import { targetOf } from './target';
import { cellOf, columnMetaOf } from './values';

// One DuckDB session (WP 5.4 plan §2.7): a connection on the process's instance for the file (instances.ts). DuckDB's
// binding is asynchronous, so it runs on the core's thread; cancel and the statement timeout interrupt it.

/** Calls that change the whole instance's logging or parser: `enable_logging` to a file breaks every later statement
 *  and aborts the process when the instance closes, and the parser must stay the one the safety gate reads. */
const REFUSED_CALLS = new Set([
  'ENABLE_LOGGING',
  'DISABLE_LOGGING',
  'TRUNCATE_DUCKDB_LOGS',
  'ENABLE_PEG_PARSER',
  'DISABLE_PEG_PARSER',
  'ENABLE_PROFILING',
  'DISABLE_PROFILING',
]);

/** The statement types a read-only session may run (with sql-tools' classification as a second check). */
const READ_ONLY_TYPES = new Set<StatementType>([
  StatementType.SELECT,
  StatementType.EXPLAIN,
  StatementType.TRANSACTION,
  StatementType.VARIABLE_SET,
  StatementType.SET,
]);
const READ_ONLY_KINDS = new Set(['read', 'transaction', 'session']);

const significant = (sql: string) =>
  tokenize(sql, 'duckdb').filter((t) => t.type !== 'whitespace' && t.type !== 'comment');

/** UNSUPPORTED when `sql` calls one of REFUSED_CALLS, quoted or not. */
function refuseInstanceCalls(sql: string): void {
  const tokens = significant(sql);
  for (const [i, token] of tokens.entries()) {
    if (tokens[i + 1]?.text !== '(') continue;
    const name =
      token.type === 'quotedIdentifier' ? token.text.slice(1, -1).replaceAll('""', '"') : token.text;
    if (REFUSED_CALLS.has(name.toUpperCase()))
      throw suiteError(
        'UNSUPPORTED',
        `DuckDB's ${name.toLowerCase()}() isn't allowed: it changes the whole database's logging or parser.`,
      );
  }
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

  constructor(
    private readonly lease: InstanceLease,
    private readonly connection: DuckDBConnection,
    private readonly readOnly: boolean,
    private readonly timeoutMs: number | null,
  ) {
    const version = duckdbVersion().replace(/^v/, '');
    this.server = { version: `DuckDB ${version}`, versionNumber: versionNumber(version), flavor: null };
    this.introspector = new DuckdbIntrospector((sql, params) => this.run(sql, params));
  }

  /** Stops whatever runs on this connection. */
  interrupt(): void {
    this.connection.interrupt();
  }

  /** A catalog query's rows, JSON-shaped (introspector.ts). */
  async run(sql: string, params: DuckDBValue[] = []): Promise<Record<string, Json>[]> {
    try {
      return (await this.connection.runAndReadAll(sql, params)).getRowObjectsJson();
    } catch (error) {
      throw duckdbError(error, sql);
    }
  }

  async execute(sql: string, options: ExecuteOptions): Promise<ExecuteResult> {
    if (this.closed) throw suiteError('CONNECTION_LOST', 'The DuckDB session is closed');
    if (options.signal.aborted) throw cancelled();
    refuseInstanceCalls(sql);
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
      if (extracted.count !== 1)
        throw suiteError('QUERY_ERROR', 'Run one statement at a time', {
          hint: 'DuckDB read this text as more than one statement.',
        });
      const prepared = await extracted.prepare(0);
      try {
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
      await this.stream(result, options);
      this.track(sql);
      const rows = result.returnType === ResultReturnType.QUERY_RESULT;
      return {
        returnedRows: rows,
        rowsAffected: result.returnType === ResultReturnType.CHANGED_ROWS ? result.rowsChanged : null,
        command: commandOf(sql),
        lastInsertId: null,
      };
    } catch (error) {
      if (error instanceof ConsumerFailure) throw error.error;
      if (options.signal.aborted) throw cancelled();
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

  /** Sends a result's rows in batches of `batchSize`, each `onRows` awaited. */
  private async stream(result: DuckDBResult, options: ExecuteOptions): Promise<void> {
    if (result.returnType !== ResultReturnType.QUERY_RESULT) return;
    const types = result.columnTypes();
    options.onColumns(result.columnNames().map((name, i) => columnMetaOf(name, types[i]!)));
    const size = Math.max(1, options.batchSize);
    let batch: CellValue[][] = [];
    const send = async (rows: CellValue[][]) => {
      try {
        await options.onRows(rows);
      } catch (error) {
        throw new ConsumerFailure(error);
      }
      if (options.signal.aborted) throw cancelled();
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
    const [row] = await this.run('SELECT current_database() AS name');
    return typeof row?.['name'] === 'string' ? row['name'] : null;
  }

  async currentSchema(): Promise<string | null> {
    const [row] = await this.run('SELECT current_schema() AS name');
    return typeof row?.['name'] === 'string' ? row['name'] : null;
  }

  async setSchema(name: string): Promise<void> {
    await this.run(`USE ${quoteIdentifier(name)}`);
  }

  isAlive(): boolean {
    return !this.closed;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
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
