import { suiteError } from '@suite/contracts';
import { Connection, Request, TYPES, type ConnectionConfiguration } from 'tedious';

// The part of a tedious connection a session uses (WP 5.3 plan Task 3.3), so the session's logic is tested against a
// stand-in (test/support) and only this file speaks to tedious. tedious's exports are read when a connection opens,
// never while this module loads (lazy loading, plan §2.1).

/** A result set's column as tedious describes it. */
export interface TdsColumn {
  colName: string;
  type: { name: string };
  dataLength?: number;
  precision?: number;
  scale?: number;
  udtInfo?: { typeName?: string } | null;
  /** Bit 0x01: nullable. */
  flags?: number;
  /** 80 is a rowversion. */
  userType?: number;
}

/** The tedious types the driver binds parameters as (bind.ts). */
export type TdsType = 'NVarChar' | 'Bit' | 'Int' | 'BigInt' | 'Float' | 'VarBinary';

export interface TdsParam {
  name: string;
  type: TdsType;
  value: unknown;
}

/** What a request reports while it runs, in the order the server sends it. */
export interface TdsHandlers {
  /** A result set starts. */
  columns(columns: TdsColumn[]): void;
  /** One row of the current result set: tedious's values, in column order. */
  row(values: unknown[]): void;
  /** A statement ended; `rowCount` is undefined when the server sent none (SET NOCOUNT ON, DECLARE). */
  done(rowCount: number | undefined): void;
  /** An informational message (PRINT, RAISERROR of severity 10 or less). */
  info(message: string): void;
}

export interface TdsPort {
  /** Runs `sql` as one batch (temporary tables and SET options outlive it). Rejects with tedious's error. */
  batch(sql: string, handlers: TdsHandlers): Promise<void>;
  /** Runs `sql` through sp_executesql, with one typed parameter each. */
  rpc(sql: string, params: readonly TdsParam[], handlers: TdsHandlers): Promise<void>;
  /** Stop and restart the rows of the request in flight. */
  pause(): void;
  resume(): void;
  /** Sends an attention for the request in flight: it ends with tedious's ECANCEL. */
  cancel(): void;
  /** Whether the server reports an open transaction (ENVCHANGE begin, commit, rollback). */
  inTransaction(): boolean;
  /** The server's descriptor of the open transaction, or null: a COMMIT then a BEGIN inside one batch changes it. */
  transactionId(): string | null;
  alive(): boolean;
  close(): Promise<void>;
}

class TediousPort implements TdsPort {
  private request: Request | null = null;
  private handlers: TdsHandlers | null = null;
  private ended = false;
  private readonly end: Promise<void>;

  constructor(private readonly connection: Connection) {
    this.end = new Promise((resolve) =>
      connection.once('end', () => {
        this.ended = true;
        resolve();
      }),
    );
    // A fatal error after login (a lost socket) also ends the connection; the request in flight gets its own error.
    connection.on('error', () => {
      this.ended = true;
    });
    connection.on('infoMessage', (message) => this.handlers?.info(message.message));
  }

  batch(sql: string, handlers: TdsHandlers): Promise<void> {
    return this.run(sql, null, handlers);
  }

  rpc(sql: string, params: readonly TdsParam[], handlers: TdsHandlers): Promise<void> {
    return this.run(sql, params, handlers);
  }

  private run(sql: string, params: readonly TdsParam[] | null, handlers: TdsHandlers): Promise<void> {
    if (this.ended) return Promise.reject(suiteError('CONNECTION_LOST', 'The SQL Server session is closed'));
    return new Promise((resolve, reject) => {
      const request = new Request(sql, (error) => {
        this.request = null;
        this.handlers = null;
        if (error) reject(error);
        else resolve();
      });
      request.on('columnMetadata', (columns) => handlers.columns(columns as unknown as TdsColumn[]));
      request.on('row', (columns: { value: unknown }[]) =>
        handlers.row(columns.map((column) => column.value)),
      );
      request.on('done', (rowCount) => handlers.done(rowCount));
      request.on('doneInProc', (rowCount) => handlers.done(rowCount));
      for (const param of params ?? []) request.addParameter(param.name, TYPES[param.type], param.value);
      this.request = request;
      this.handlers = handlers;
      if (params) this.connection.execSql(request);
      else this.connection.execSqlBatch(request);
    });
  }

  pause(): void {
    this.request?.pause();
  }

  resume(): void {
    this.request?.resume();
  }

  cancel(): void {
    this.connection.cancel();
  }

  inTransaction(): boolean {
    return this.connection.inTransaction;
  }

  transactionId(): string | null {
    return this.connection.inTransaction
      ? this.connection.currentTransactionDescriptor().toString('hex')
      : null;
  }

  alive(): boolean {
    return !this.ended;
  }

  close(): Promise<void> {
    if (!this.ended) this.connection.close();
    return this.end;
  }
}

/**
 * A logged-in connection. `signal` aborts the login: the connection closes and the call rejects CANCELLED. Rejects
 * with tedious's own error otherwise (errors.ts maps it).
 */
export function openTds(config: ConnectionConfiguration, signal: AbortSignal): Promise<TdsPort> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(suiteError('CANCELLED', 'Connecting was cancelled.'));
    const connection = new Connection(config);
    const port = new TediousPort(connection);
    const onAbort = () => {
      connection.close();
      reject(suiteError('CANCELLED', 'Connecting was cancelled.'));
    };
    // tedious keeps only the last of the server's login errors ("Login failed"); the first says why (4060: no such
    // database), so errors.ts gets them all.
    const serverErrors: { number: number; message: string }[] = [];
    const onErrorMessage = (token: { number: number; message: string }) =>
      serverErrors.push({ number: token.number, message: token.message });
    connection.on('errorMessage', onErrorMessage);
    signal.addEventListener('abort', onAbort, { once: true });
    connection.connect((error) => {
      signal.removeEventListener('abort', onAbort);
      connection.removeListener('errorMessage', onErrorMessage);
      if (error) reject(serverErrors.length > 0 ? Object.assign(error, { serverErrors }) : error);
      else resolve(port);
    });
  });
}

/** Handlers for a request whose results don't matter. */
export const IGNORE: TdsHandlers = {
  columns: () => undefined,
  row: () => undefined,
  done: () => undefined,
  info: () => undefined,
};

/** Every row of a batch's result sets, as tedious's values: for the driver's own small queries. */
export async function rowsOf(port: TdsPort, sql: string): Promise<unknown[][]> {
  const rows: unknown[][] = [];
  await port.batch(sql, { ...IGNORE, row: (values) => rows.push(values) });
  return rows;
}
