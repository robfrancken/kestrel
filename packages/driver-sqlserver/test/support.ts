import type { CellValue, ColumnMeta } from '@suite/contracts';
import type { ConnectParams, DriverSession, ExecuteOptions, ExecuteResult } from '@suite/driver-api';

import { SqlserverSession, type SessionOptions } from '../src/session';
import type { TdsColumn, TdsHandlers, TdsParam, TdsPort } from '../src/tds-port';

// Helpers for the SQL Server driver's unit tests (WP 5.3 plan §9): connection parameters, and a stand-in for the
// tedious connection that records what a session sends and replays scripted replies.

export const PASSWORD = 'pw-7c2e91';

export function params(overrides: Partial<ConnectParams> = {}): ConnectParams {
  return {
    host: 'db.example.test',
    port: 1433,
    socketPath: null,
    user: 'suite',
    password: PASSWORD,
    database: null,
    file: null,
    ssl: { mode: 'verify-full', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: 'suite-test',
    connectTimeoutMs: 10_000,
    statementTimeoutMs: null,
    ...overrides,
  };
}

export type FakeEvent =
  { columns: TdsColumn[] } | { row: unknown[] } | { done: number | undefined } | { info: string };

/** What the stand-in does for one request. */
export interface FakeReply {
  events?: FakeEvent[];
  /** Rejects the request with this error after the events. */
  error?: Error;
  /** Ends only when cancelled (with tedious's ECANCEL), or after `endAfterMs`. */
  hang?: boolean;
  endAfterMs?: number;
  /** The transaction state the server reports once the request ends. */
  inTransaction?: boolean;
  /** The batch ended its transaction and began another (`EXEC('COMMIT; BEGIN TRAN')`): the server's id changes. */
  restartsTransaction?: boolean;
}

export interface Sent {
  sql: string;
  params: readonly TdsParam[] | null;
}

export class FakeTds implements TdsPort {
  readonly sent: Sent[] = [];
  cancels = 0;
  pauses = 0;
  transaction = false;
  dead = false;
  /** Numbers each transaction the server opens, as its transaction descriptor would. */
  private transactions = 0;
  private paused = false;
  private cancelled = false;
  private wake: (() => void) | null = null;
  private stop: ((error: Error) => void) | null = null;

  constructor(private readonly reply: (sql: string) => FakeReply | undefined) {}

  batch(sql: string, handlers: TdsHandlers): Promise<void> {
    return this.run(sql, null, handlers);
  }

  rpc(sql: string, params: readonly TdsParam[], handlers: TdsHandlers): Promise<void> {
    return this.run(sql, params, handlers);
  }

  private async run(sql: string, params: readonly TdsParam[] | null, handlers: TdsHandlers): Promise<void> {
    this.sent.push({ sql, params });
    const reply = this.reply(sql) ?? {};
    this.cancelled = false;
    await Promise.resolve();
    try {
      // As tedious: a paused request holds its tokens, its end included, and a cancel ends it ECANCEL.
      for (const event of reply.events ?? []) {
        await this.whilePaused();
        if ('columns' in event) handlers.columns(event.columns);
        else if ('row' in event) handlers.row(event.row);
        else if ('done' in event) handlers.done(event.done);
        else handlers.info(event.info);
      }
      await this.whilePaused();
      if (reply.hang || reply.endAfterMs !== undefined)
        await new Promise<void>((resolve, reject) => {
          if (this.cancelled) return reject(tediousError('Canceled.', 'ECANCEL'));
          this.stop = reject;
          if (reply.endAfterMs !== undefined) setTimeout(resolve, reply.endAfterMs);
        });
      if (reply.error) throw reply.error;
    } finally {
      this.stop = null;
      if (reply.inTransaction === true && !this.transaction) this.transactions++;
      if (reply.inTransaction !== undefined) this.transaction = reply.inTransaction;
      if (reply.restartsTransaction) this.transactions++;
    }
  }

  private async whilePaused(): Promise<void> {
    while (this.paused && !this.cancelled) await new Promise<void>((resolve) => (this.wake = resolve));
    if (this.cancelled) throw tediousError('Canceled.', 'ECANCEL');
  }

  pause(): void {
    this.paused = true;
    this.pauses++;
  }

  resume(): void {
    this.paused = false;
    this.wake?.();
    this.wake = null;
  }

  cancel(): void {
    this.cancels++;
    this.cancelled = true;
    this.paused = false;
    this.wake?.();
    this.stop?.(tediousError('Canceled.', 'ECANCEL'));
  }

  inTransaction(): boolean {
    return this.transaction;
  }

  transactionId(): string | null {
    return this.transaction ? `t${this.transactions}` : null;
  }

  alive(): boolean {
    return !this.dead;
  }

  close(): Promise<void> {
    this.dead = true;
    return Promise.resolve();
  }
}

export const fakeTds = (reply: (sql: string) => FakeReply | undefined = () => undefined): FakeTds =>
  new FakeTds(reply);

/** An error shaped as tedious's RequestError or ConnectionError. */
export function tediousError(message: string, code: string, fields: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code, ...fields });
}

/** A server error, as tedious reports one: RequestError EREQUEST with the server's number, state, class and line. */
export const serverError = (
  number: number,
  message: string,
  lineNumber = 1,
  fields: Record<string, unknown> = {},
) => tediousError(message, 'EREQUEST', { number, state: 1, class: 16, lineNumber, procName: '', ...fields });

export const column = (colName: string, name: string, more: Partial<TdsColumn> = {}): TdsColumn => ({
  colName,
  type: { name },
  flags: 0,
  ...more,
});

export function session(port: TdsPort, options: Partial<SessionOptions> = {}): SqlserverSession {
  return new SqlserverSession(port, { version: '16.0.4215.2', versionNumber: 160042, flavor: null }, '57', {
    readOnly: false,
    statementTimeoutMs: null,
    password: PASSWORD,
    ...options,
  });
}

export interface Ran {
  result: ExecuteResult;
  columns: ColumnMeta[][];
  batches: CellValue[][][];
  notices: string[];
}

/** Runs `sql` and collects what the session reports. */
export async function run(
  target: DriverSession,
  sql: string,
  options: Partial<ExecuteOptions> = {},
): Promise<Ran> {
  const ran: Omit<Ran, 'result'> = { columns: [], batches: [], notices: [] };
  const result = await target.execute(sql, {
    signal: new AbortController().signal,
    batchSize: 1000,
    onColumns: (columns) => ran.columns.push(columns),
    onRows: (rows) => {
      ran.batches.push(rows);
      return Promise.resolve();
    },
    onNotice: (message) => ran.notices.push(message),
    ...options,
  });
  return { result, ...ran };
}
