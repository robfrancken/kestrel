import { openHttp, type InStmt, type RowsResult } from '@libsql/hrana-client';
import { suiteError, type SuiteErrorException } from '@suite/contracts';
import type {
  ConnectParams,
  DriverSession,
  ExecuteOptions,
  ExecuteResult,
  Introspector,
  ServerInfo,
} from '@suite/driver-api';
import { bindValues, commandOf, SqliteIntrospector, type Run } from '@suite/driver-sqlite/family';
import { classify, splitStatements, tokenize } from '@suite/sql-tools';

import { endpointOf } from './endpoint';
import { libsqlError } from './errors';
import { hranaFetch } from './fetch';
import { objectsOf, resultOf } from './values';

// A libSQL session (WP 5.7 plan §2.5–§2.6, §2.11): one Hrana stream, a server-side SQLite connection that keeps its
// state while requests keep coming. A libSQL server drops a stream 10 s after its last request. Inside a transaction
// the session keeps its stream alive; outside one it reports itself dead after IDLE_LIMIT_MS, and the core reconnects
// it on next use and runs the startup SQL again (spec 01 §4.1). Hrana has no cancel: cancel and the statement timeout
// abort the request in flight, and the next statement runs on a new stream.
//
// It speaks Hrana 2, whose answers are JSON, never Hrana 3: hrana-client 0.10.0 offers protocol 3 only over protobuf,
// and its protobuf decoder loops forever on a negative field length, which would freeze the whole core (the security
// review of #251). Protocol 2 has no get_autocommit, so the transaction state follows the statements' keywords.
//
// A stream lost inside a transaction takes the transaction with it: the server rolls it back when it drops the stream.
// Nothing runs on a new stream after that, where it would commit on its own; the session reports CONNECTION_LOST and
// is dead, so the core reconnects it and tells the user the transaction is gone.

/** Under the 10 s after which a libSQL server drops an unused stream. */
export const IDLE_LIMIT_MS = 8_000;
/** How often a stream holding a transaction is kept alive. */
export const KEEPALIVE_MS = 4_000;

/** What a session needs of a Hrana stream: hrana-client's HttpStream, or a stand-in in tests. */
export interface HranaStream {
  query(stmt: InStmt): Promise<RowsResult>;
  close(): void;
  readonly closed: boolean;
}

/** The signal every request of a session carries: aborting it ends whatever is in flight. */
export class InFlight {
  private controller = new AbortController();
  get signal(): AbortSignal {
    return this.controller.signal;
  }
  abort(): void {
    this.controller.abort();
    this.controller = new AbortController();
  }
}

export interface SessionDeps {
  openStream(): HranaStream;
  /** The stream the connect check ran on, if any: the session starts on it. */
  stream?: HranaStream;
  server: ServerInfo;
  /** SQLite's version as the server reports it, for the Info tab. */
  sqliteVersion?: string;
  readOnly: boolean;
  statementTimeoutMs: number | null;
  token: string | null;
  inFlight?: InFlight;
  /** Closes the Hrana client. */
  close(): void;
}

type Stop = 'cancel' | 'timeout';

const WRITES_COUNTED = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE']);

/** The transaction state after `sql` ran, by its first words. */
function transactionAfter(sql: string, active: boolean): boolean {
  const [first, second, third] = tokenize(sql, 'sqlite')
    .filter((token) => token.type !== 'whitespace' && token.type !== 'comment')
    .slice(0, 3)
    .map((token) => token.text.toUpperCase());
  if (first === 'BEGIN' || first === 'SAVEPOINT') return true;
  if (first === 'COMMIT' || first === 'END') return false;
  if (first === 'ROLLBACK')
    return second === 'TO' || (second === 'TRANSACTION' && third === 'TO') ? active : false;
  return active;
}

const lostTransaction = (detail?: string): SuiteErrorException =>
  suiteError(
    'CONNECTION_LOST',
    'The connection to the libSQL server was lost inside a transaction, so the transaction was rolled back.',
    detail === undefined ? {} : { detail },
  );

/** The server's codes for a stream it dropped before running the request (it checks the baton first). */
const serverDroppedStream = (code: string | undefined): boolean =>
  code === 'STREAM_EXPIRED' || (code?.startsWith('BATON_') ?? false);

/** Whether a read-only session may send `sql`: reads and transaction control only (plan §2.11). */
function refuseWrite(sql: string): void {
  const { kind } = classify(sql, 'sqlite');
  if (kind !== 'read' && kind !== 'transaction')
    throw suiteError('READ_ONLY_VIOLATION', 'This libSQL connection is read-only: only reads are sent.');
}

export class LibsqlSession implements DriverSession {
  readonly server: ServerInfo;
  readonly backendId = null;
  readonly introspector: Introspector;
  private stream: HranaStream | null;
  private readonly inFlight: InFlight;
  private inTransaction = false;
  private lastUsed = Date.now();
  private closed = false;
  /** A stream lost inside a transaction: the core must reconnect. */
  private dead = false;
  private busy = false;
  private keepalive: ReturnType<typeof setInterval> | null = null;
  /** Stops the statement running now, if any. */
  private stopRunning: ((why: Stop) => void) | null = null;

  constructor(private readonly deps: SessionDeps) {
    this.server = deps.server;
    this.stream = deps.stream ?? null;
    this.inFlight = deps.inFlight ?? new InFlight();
    this.introspector = new SqliteIntrospector(this.run, null, deps.sqliteVersion ?? deps.server.version);
  }

  async execute(sql: string, opts: ExecuteOptions): Promise<ExecuteResult> {
    if (this.closed) throw suiteError('CONNECTION_LOST', 'This libSQL session is closed');
    if (this.dead) throw lostTransaction();
    if (splitStatements(sql, 'sqlite').length > 1)
      throw suiteError('QUERY_ERROR', 'Run one statement at a time');
    if (this.deps.readOnly) refuseWrite(sql);
    if (opts.signal.aborted) throw suiteError('CANCELLED', 'Cancelled before it started');
    let stopped: Stop | null = null;
    const stop = (why: Stop): void => {
      if (stopped !== null) return;
      stopped = why;
      this.inFlight.abort();
    };
    const onAbort = (): void => stop('cancel');
    opts.signal.addEventListener('abort', onAbort, { once: true });
    const timeout = this.deps.statementTimeoutMs;
    const timer = timeout === null ? null : setTimeout(() => stop('timeout'), timeout);
    this.stopRunning = stop;
    this.busy = true;
    try {
      const result = await this.send([sql, bindValues(opts.params)], sql, () => stopped);
      const { columns, rows } = resultOf(result);
      if (columns.length > 0) opts.onColumns(columns);
      for (let at = 0; at < rows.length; at += opts.batchSize) {
        if (stopped !== null) throw libsqlError(null, { sql, token: this.deps.token, cause: stopped });
        await opts.onRows(rows.slice(at, at + opts.batchSize));
      }
      const command = commandOf(sql);
      return {
        returnedRows: columns.length > 0,
        rowsAffected: command !== null && WRITES_COUNTED.has(command) ? result.affectedRowCount : null,
        command,
        lastInsertId:
          command === 'INSERT' && result.lastInsertRowid !== undefined
            ? String(result.lastInsertRowid)
            : null,
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
      opts.signal.removeEventListener('abort', onAbort);
      this.stopRunning = null;
      this.busy = false;
      this.syncKeepalive();
    }
  }

  /** Catalog queries for the SQLite introspection, on the same stream. */
  private readonly run: Run = async (sql, params) => {
    if (this.closed) throw suiteError('CONNECTION_LOST', 'This libSQL session is closed');
    if (this.dead) throw lostTransaction();
    return objectsOf(await this.send([sql, params ?? []], null, () => null));
  };

  /**
   * Sends one statement on the session's stream. `track` is the statement whose effect on the transaction state
   * counts (null for catalog queries). A stream the server dropped outside a transaction is replaced and the
   * statement sent once more: the server refused the baton before running anything.
   */
  private async send(stmt: InStmt, track: string | null, stopped: () => Stop | null): Promise<RowsResult> {
    const text = Array.isArray(stmt) ? stmt[0] : stmt;
    const sql = typeof text === 'string' ? text : null;
    const token = this.deps.token;
    for (let attempt = 0; ; attempt++) {
      const stream = this.streamNow();
      const wasInTransaction = this.inTransaction;
      try {
        const result = await stream.query(stmt);
        this.lastUsed = Date.now();
        if (track !== null) this.inTransaction = transactionAfter(track, this.inTransaction);
        return result;
      } catch (error) {
        const why = stopped();
        if (why !== null || stream.closed) this.drop(stream);
        if (why !== null) {
          // The server keeps the transaction, and its write lock, until it drops the stream: end the session.
          if (wasInTransaction) this.lose();
          throw libsqlError(error, { sql, token, cause: why });
        }
        const mapped = libsqlError(error, { sql, token });
        // hrana-client closes a stream on any failed request (HTTP error, network, protocol, the size cap): inside a
        // transaction, whatever the error, the transaction went with it.
        if (wasInTransaction && (stream.closed || mapped.code === 'CONNECTION_LOST')) {
          this.drop(stream);
          throw this.lose(mapped.message);
        }
        if (mapped.code === 'CONNECTION_LOST') {
          this.drop(stream);
          // Only the server's refusal of the baton proves it ran nothing; a dropped connection may have run it.
          if (attempt === 0 && serverDroppedStream(mapped.engineCode)) continue;
        }
        if (track !== null && /no transaction is active/i.test(mapped.message)) this.inTransaction = false;
        throw mapped;
      }
    }
  }

  /**
   * The stream to send on: a new one when there is none, or when the server has dropped an idle one by now. Never a
   * new one inside a transaction: the statement would run outside it and commit on its own.
   */
  private streamNow(): HranaStream {
    if (this.inTransaction && (this.stream === null || this.stream.closed)) {
      if (this.stream !== null) this.drop(this.stream);
      throw this.lose();
    }
    const idle = !this.inTransaction && Date.now() - this.lastUsed >= IDLE_LIMIT_MS;
    if (this.stream !== null && !this.stream.closed && !idle) return this.stream;
    if (this.stream !== null) this.drop(this.stream);
    this.stream = this.deps.openStream();
    return this.stream;
  }

  private drop(stream: HranaStream): void {
    if (!stream.closed) stream.close();
    if (this.stream === stream) this.stream = null;
  }

  /** The transaction is gone with its stream: the session is dead, and the core reconnects it. */
  private lose(detail?: string): SuiteErrorException {
    this.inTransaction = false;
    this.dead = true;
    this.syncKeepalive();
    return lostTransaction(detail);
  }

  /** A keep-alive while a transaction is open, so the server doesn't drop its stream (plan §2.5). */
  private syncKeepalive(): void {
    if (this.inTransaction && !this.closed && this.keepalive === null) {
      this.keepalive = setInterval(() => void this.ping(), KEEPALIVE_MS);
      this.keepalive.unref?.();
    } else if ((!this.inTransaction || this.closed) && this.keepalive !== null) {
      clearInterval(this.keepalive);
      this.keepalive = null;
    }
  }

  private async ping(): Promise<void> {
    const stream = this.stream;
    if (this.busy || this.closed || stream === null || stream.closed) return;
    if (Date.now() - this.lastUsed < KEEPALIVE_MS) return;
    this.busy = true;
    try {
      await stream.query('SELECT 1');
      this.lastUsed = Date.now();
    } catch {
      // Whatever failed, the transaction can't be trusted any more: the next statement reports it lost.
      this.drop(stream);
      this.lose();
    } finally {
      this.busy = false;
    }
  }

  /** Stops the statement running now (DriverDescriptor.cancel). */
  cancel(): void {
    this.stopRunning?.('cancel');
  }

  transactionState(): 'idle' | 'active' {
    return this.inTransaction ? 'active' : 'idle';
  }

  currentDatabase(): Promise<string | null> {
    return Promise.resolve('main');
  }

  currentSchema(): Promise<string | null> {
    return Promise.resolve(null);
  }

  isAlive(): boolean {
    return !this.closed && !this.dead && (this.inTransaction || Date.now() - this.lastUsed < IDLE_LIMIT_MS);
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    this.syncKeepalive();
    this.inFlight.abort();
    if (this.stream !== null) this.drop(this.stream);
    this.deps.close();
    return Promise.resolve();
  }
}

/** `3.45.1` → 3045001. */
const versionNumber = (version: string): number | null => {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? Number(match[1]) * 1_000_000 + Number(match[2]) * 1_000 + Number(match[3]) : null;
};

export async function connectLibsql(params: ConnectParams, signal: AbortSignal): Promise<LibsqlSession> {
  if (!params.fetch)
    throw suiteError(
      'INTERNAL',
      'This core can’t open HTTP connections: it gave the libSQL driver no fetch.',
    );
  const { baseUrl, namespace } = endpointOf(params);
  const token = params.password === null || params.password === '' ? null : params.password;
  const inFlight = new InFlight();
  // Protocol 2 (JSON): hrana-client's protocol 3 is protobuf only, which a hostile server can freeze (see above).
  const client = openHttp(
    baseUrl,
    token ?? undefined,
    hranaFetch(params.fetch, baseUrl, namespace, () => inFlight.signal),
  );
  client.intMode = 'bigint';
  const connecting = AbortSignal.any([signal, AbortSignal.timeout(params.connectTimeoutMs)]);
  const onAbort = (): void => inFlight.abort();
  connecting.addEventListener('abort', onAbort, { once: true });
  try {
    const stream = client.openStream();
    const result = await stream.query('SELECT sqlite_version()');
    const reported = result.rows[0]?.[0];
    const sqliteVersion = typeof reported === 'string' ? reported : '';
    return new LibsqlSession({
      openStream: () => client.openStream(),
      stream,
      server: {
        version: `libSQL ${sqliteVersion}`,
        versionNumber: versionNumber(sqliteVersion),
        flavor: 'libsql',
      },
      sqliteVersion,
      readOnly: params.readOnly,
      statementTimeoutMs: params.statementTimeoutMs,
      token,
      inFlight,
      close: () => client.close(),
    });
  } catch (error) {
    client.close();
    if (signal.aborted) throw suiteError('CANCELLED', 'Connecting was cancelled');
    if (connecting.aborted)
      throw suiteError('CONNECTION_TIMEOUT', 'The libSQL server didn’t answer in time.', { retryable: true });
    throw libsqlError(error, { sql: null, token });
  } finally {
    connecting.removeEventListener('abort', onAbort);
  }
}

export function cancelLibsql(target: DriverSession): Promise<void> {
  if (!(target instanceof LibsqlSession))
    return Promise.reject(suiteError('INVALID_INPUT', 'Not a libSQL session'));
  target.cancel();
  return Promise.resolve();
}
