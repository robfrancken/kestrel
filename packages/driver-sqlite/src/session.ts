import { suiteError } from '@suite/contracts';
import type {
  ConnectParams,
  DriverSession,
  ExecuteOptions,
  ExecuteResult,
  Introspector,
  ServerInfo,
} from '@suite/driver-api';

import { bindValues } from './bind';
import { commandOf } from './execute';
import { SqliteIntrospector } from './introspector';
import { openOptions } from './options';
import { WorkerClient } from './worker/client';
import type { OpenOptions, QueryParam, QueryRow } from './worker/protocol';

// One SQLite session (spec 02 §7.3, WP 1.3 item 2): a worker thread that owns one better-sqlite3 database.

/** '3.45.1' → 3045001, the way SQLITE_VERSION_NUMBER counts. */
export function versionNumber(version: string): number | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!match) return null;
  return Number(match[1]) * 1_000_000 + Number(match[2]) * 1000 + Number(match[3]);
}

const cancelled = () => suiteError('CANCELLED', 'The statement was cancelled');
const ROLLED_BACK = 'The statement was cancelled, so the open transaction was rolled back.';

export class SqliteSession implements DriverSession {
  readonly server: ServerInfo;
  readonly introspector: Introspector;
  private client: WorkerClient | null;
  private closed = false;
  /** Calls in flight, and the `onNotice` of the statement among them. */
  private busy = 0;
  private notice: ((message: string) => void) | null = null;
  /** Counts cancels, so a call that was still starting its worker when one came gives up too. */
  private generation = 0;
  /** The worker being started after a cancel, shared by every call that needs it. */
  private starting: { promise: Promise<WorkerClient>; controller: AbortController } | null = null;

  constructor(
    private readonly options: OpenOptions,
    client: WorkerClient,
  ) {
    this.client = client;
    this.server = { version: client.version, versionNumber: versionNumber(client.version), flavor: null };
    this.introspector = new SqliteIntrospector(
      (sql, params) => this.run(sql, params),
      options.file,
      client.version,
    );
  }

  /** The current worker's thread id, which changes when a cancel restarts it. */
  get backendId(): string | null {
    return this.client ? String(this.client.threadId) : null;
  }

  /** The current worker; null after a cancel until the next call starts a new one. */
  get worker(): WorkerClient | null {
    return this.client;
  }

  /** Runs a catalog query in the worker and returns every row. */
  run(sql: string, params: QueryParam[] = []): Promise<QueryRow[]> {
    return this.busyWith(null, (client) => client.query(sql, params));
  }

  /** Runs exactly one statement in the worker, streaming its rows with backpressure (spec 02 §7.3). */
  async execute(sql: string, options: ExecuteOptions): Promise<ExecuteResult> {
    if (options.signal.aborted) throw cancelled();
    const params = bindValues(options.params);
    const onAbort = () => this.cancel();
    options.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const notice = options.onNotice ? (message: string) => options.onNotice?.(message) : null;
      return await this.busyWith(notice, (client) => client.execute(sql, commandOf(sql), params, options));
    } finally {
      options.signal.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Cancels whatever is running (WP 1.3 item 4): the worker is terminated and the next call starts a new one. An open
   * transaction is lost with it, which the running statement's `onNotice` hears about. With nothing running this does
   * nothing, so an idle transaction survives a stray cancel. `:memory:` databases start empty again.
   */
  cancel(): void {
    if (this.busy === 0) return;
    // Calls still waiting for a worker give up too (busyWith compares generations).
    this.generation++;
    this.starting?.controller.abort();
    const client = this.client;
    if (!client) return;
    if (client.inTransaction) this.notice?.(ROLLED_BACK);
    this.client = null;
    client.terminate(cancelled());
  }

  /** From `db.inTransaction` after the last statement. SQLite has no failed-transaction state. */
  transactionState(): 'idle' | 'active' | 'failed' | 'unknown' {
    return this.client?.inTransaction ? 'active' : 'idle';
  }

  currentDatabase(): Promise<string | null> {
    return Promise.resolve('main');
  }

  currentSchema(): Promise<string | null> {
    return Promise.resolve(null);
  }

  isAlive(): boolean {
    return !this.closed;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.starting?.controller.abort();
    const client = this.client;
    this.client = null;
    await client?.close();
  }

  /** The running worker, restarting one when a cancel ended the last. */
  private require(): Promise<WorkerClient> {
    if (this.closed) return Promise.reject(suiteError('CONNECTION_LOST', 'The SQLite session is closed'));
    if (this.client?.running) return Promise.resolve(this.client);
    // Calls that arrive together share one start, so they run on one worker (one database for :memory:).
    if (!this.starting) {
      const controller = new AbortController();
      const promise = WorkerClient.start(this.options, controller.signal)
        .then((client) => {
          if (this.closed) {
            client.terminate(suiteError('CONNECTION_LOST', 'The SQLite session is closed'));
            throw suiteError('CONNECTION_LOST', 'The SQLite session is closed');
          }
          this.client = client;
          return client;
        })
        .finally(() => {
          this.starting = null;
        });
      this.starting = { promise, controller };
    }
    return this.starting.promise;
  }

  /** Runs `work` on the worker, counted as busy so a cancel knows there is something to stop. */
  private async busyWith<T>(
    notice: ((message: string) => void) | null,
    work: (client: WorkerClient) => Promise<T>,
  ): Promise<T> {
    const generation = this.generation;
    this.busy++;
    if (notice) this.notice = notice;
    try {
      const client = await this.require();
      if (generation !== this.generation) throw cancelled();
      return await work(client);
    } finally {
      this.busy--;
      if (notice && this.notice === notice) this.notice = null;
    }
  }
}

/** Opens a session: validates the params, starts the worker and opens the file in it. */
export async function connectSqlite(params: ConnectParams, signal: AbortSignal): Promise<SqliteSession> {
  const options = openOptions(params);
  const client = await WorkerClient.start(options, signal);
  return new SqliteSession(options, client);
}
