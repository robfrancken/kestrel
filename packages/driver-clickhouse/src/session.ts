import { suiteError } from '@suite/contracts';
import type {
  DriverSession,
  ExecuteOptions,
  ExecuteResult,
  Introspector,
  ServerInfo,
} from '@suite/driver-api';
import { classify, quoteIdentifier } from '@suite/sql-tools';

import { ClickHouseError } from '@clickhouse/client-web';

import { bindParams, escapeParam, type Bound } from './bind';
import type { ChClient } from './client';
import { clickhouseError } from './errors';
import { ClickhouseIntrospector } from './introspector';
import { readNotice } from './progress';
import { totalCapped } from './fetch';
import { assertReadOnlyAllowed } from './read-only';
import { ResultSink } from './result';
import { Running } from './running';
import { commandOf, oneStatement, written } from './statement';
import { assertQuerySettingsAllowed } from './settings';
import { interceptOf, type Intercept, type SessionState } from './state';
import { readLines } from './stream';

// A ClickHouse session (WP 5.5 plan §2.5, §2.6, §2.9): no server session, only the state the driver keeps
// (state.ts), sent with every request. Each statement is one request asking for JSONCompactEachRowWithProgress, with
// the driver's own settings, which make every value exact; its answer is streamed into the core with backpressure.
// Cancel and the statement timeout stop it (running.ts). Catalog queries (`run`) are stateless reads.

export const RESULT_FORMAT = 'JSONCompactEachRowWithProgress';

/** The settings the driver sends with every statement (§2.6); `max_execution_time` and `readonly` are added per request. */
export const OWNED_SETTINGS: Readonly<Record<string, string>> = {
  default_format: RESULT_FORMAT,
  output_format_json_quote_64bit_integers: '1',
  output_format_json_quote_decimals: '1',
  output_format_json_quote_denormals: '1',
  output_format_json_quote_64bit_floats: '0',
  output_format_json_named_tuples_as_objects: '1',
  date_time_output_format: 'iso',
  http_write_exception_in_output_format: '1',
  cancel_http_readonly_queries_on_client_close: '1',
};

/** The most a catalog query's answer may hold (review of #511, L4): its rows are kept whole. */
export const MAX_CATALOG_BYTES = 64 * 1024 * 1024;

const catalogTooLarge = () =>
  suiteError(
    'QUERY_ERROR',
    `The server’s catalog answer is larger than ${MAX_CATALOG_BYTES / 1024 / 1024} MiB, the most this connection reads.`,
  );

export interface SessionDeps {
  client: ChClient;
  server: ServerInfo;
  state: SessionState;
  /** The server's `timezone()`, for DateTime columns without a zone of their own. */
  serverZone: string;
  password: string | null;
  statementTimeoutMs: number | null;
  connectTimeoutMs: number;
  /** What connect found worth saying once (the first statement's notices carry it): drivers have no log. */
  warnings?: string[];
}

const formatError = () =>
  suiteError(
    'QUERY_ERROR',
    'This statement asks for its own output format, which the results grid can’t read.',
    {
      hint: 'Remove the FORMAT clause; Export writes CSV, JSON and other formats.',
    },
  );

const DONE = { returnedRows: false, rowsAffected: null, lastInsertId: null } as const;

export class ClickhouseSession implements DriverSession {
  readonly server: ServerInfo;
  readonly backendId = null;
  readonly introspector: Introspector;
  readonly state: SessionState;
  private closed = false;
  private readonly running = new Set<Running>();
  private readonly requests = new Set<AbortController>();
  private warnings: string[];

  constructor(private readonly deps: SessionDeps) {
    this.server = deps.server;
    this.state = deps.state;
    this.introspector = new ClickhouseIntrospector(this);
    this.warnings = deps.warnings ?? [];
  }

  async execute(sql: string, opts: ExecuteOptions): Promise<ExecuteResult> {
    this.assertOpen();
    for (const warning of this.warnings.splice(0)) opts.onNotice?.(warning);
    const text = oneStatement(sql);
    if (this.state.readOnly) assertReadOnlyAllowed(text, this.state.outsideFunctions);
    const intercept = interceptOf(text);
    if (intercept !== null) return this.handle(intercept, text, opts);
    assertQuerySettingsAllowed(text);
    const { kind, reasons } = classify(text, 'clickhouse');
    const read = kind === 'read' && !reasons.includes('disablesReadOnly');
    return this.stream(text, bindParams(text, opts.params ?? []), read ? 'read' : 'other', opts);
  }

  /** A stateless catalog query: a read, with `{name:String}` parameters, answering rows as objects of raw values. */
  async run(sql: string, params: Record<string, string> = {}): Promise<Record<string, unknown>[]> {
    this.assertOpen();
    const controller = new AbortController();
    this.requests.add(controller);
    try {
      const answer = await this.deps.client.exec(sql, {
        queryId: crypto.randomUUID(),
        settings: this.state.requestSettings(OWNED_SETTINGS, 'read'),
        params: Object.fromEntries(Object.entries(params).map(([name, value]) => [name, escapeParam(value)])),
        role: this.state.role,
        signal: controller.signal,
      });
      if (answer.format !== null && answer.format !== RESULT_FORMAT) {
        await answer.body.cancel();
        throw formatError();
      }
      const rows: Record<string, unknown>[] = [];
      let names: string[] = [];
      await readLines(totalCapped(answer.body, MAX_CATALOG_BYTES, catalogTooLarge), {
        meta: (columns) => void (names = columns.map((column) => column.name)),
        row: (values) => void rows.push(Object.fromEntries(names.map((name, i) => [name, values[i]]))),
        progress: () => undefined,
        extra: () => undefined,
      });
      return rows;
    } catch (error) {
      throw clickhouseError(error, { sql: null, password: this.deps.password });
    } finally {
      this.requests.delete(controller);
    }
  }

  /** Stops every statement running now (DriverDescriptor.cancel), once each kill has answered or been given up. */
  async cancel(): Promise<void> {
    await Promise.all([...this.running].map((running) => running.stop('cancel')));
  }

  async useDatabase(name: string): Promise<void> {
    this.assertOpen();
    await this.use(name);
  }

  transactionState(): 'idle' {
    return 'idle';
  }

  currentDatabase(): Promise<string | null> {
    return Promise.resolve(this.state.database);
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
    for (const running of this.running) running.controller.abort();
    for (const controller of this.requests) controller.abort();
    await this.deps.client.close();
  }

  private assertOpen(): void {
    if (this.closed) throw suiteError('CONNECTION_LOST', 'This ClickHouse session is closed');
  }

  private async use(name: string): Promise<void> {
    const [row] = await this.run(`EXISTS DATABASE ${quoteIdentifier(name, 'clickhouse')}`);
    const exists = row === undefined ? undefined : Object.values(row)[0];
    if (exists !== 1 && exists !== '1')
      throw suiteError('DATABASE_NOT_FOUND', `There is no database ${name}.`);
    this.state.database = name;
  }

  private async handle(intercept: Intercept, text: string, opts: ExecuteOptions): Promise<ExecuteResult> {
    const { state } = this;
    switch (intercept.kind) {
      case 'refuse':
        throw intercept.error;
      case 'use':
        await this.use(intercept.name);
        return { ...DONE, command: 'USE' };
      case 'role':
        state.role = intercept.role;
        return { ...DONE, command: 'SET ROLE' };
      case 'set':
        // The server refuses to change `readonly` under `readonly = 2`, even to 2: the driver keeps it.
        if (intercept.readOnly === false && state.profileReadOnly === 2)
          throw suiteError('READ_ONLY_VIOLATION', 'This ClickHouse user is read-only.');
        if (intercept.send !== null)
          await this.stream(intercept.send, { sql: intercept.send, params: {} }, 'other', {
            ...opts,
            onColumns: () => undefined,
            onRows: () => Promise.resolve(),
          });
        for (const [name, value] of intercept.pairs) state.settings.set(name, value);
        if (intercept.readOnly !== null) state.readOnly = intercept.readOnly;
        return { ...DONE, command: commandOf(text) };
    }
  }

  private async stream(
    text: string,
    bound: Bound,
    kind: 'read' | 'other',
    opts: ExecuteOptions,
  ): Promise<ExecuteResult> {
    if (opts.signal.aborted) throw suiteError('CANCELLED', 'Cancelled before it started');
    const { client, statementTimeoutMs, password } = this.deps;
    const running = new Running(client, this.deps.connectTimeoutMs);
    this.running.add(running);
    const onAbort = (): void => void running.stop('cancel');
    opts.signal.addEventListener('abort', onAbort, { once: true });
    const timer =
      statementTimeoutMs === null ? null : setTimeout(() => void running.stop('timeout'), statementTimeoutMs);
    const owned =
      statementTimeoutMs === null
        ? OWNED_SETTINGS
        : { ...OWNED_SETTINGS, max_execution_time: String(Math.ceil(statementTimeoutMs / 1000)) };
    const sink = new ResultSink(opts, this.state.zone(this.deps.serverZone), running.stopped);
    /** The server answered, so the statement started there and runs until it ends or is killed. */
    let answered = false;
    try {
      const answer = await client.exec(bound.sql, {
        queryId: running.queryId,
        settings: this.state.requestSettings(owned, kind),
        params: bound.params,
        role: this.state.role,
        signal: running.controller.signal,
      });
      answered = true;
      if (answer.format !== null && answer.format !== RESULT_FORMAT) {
        await answer.body.cancel();
        throw formatError();
      }
      await readLines(answer.body, sink);
      await sink.flush();
      if (running.reason !== null) throw new Error('stopped');
      sink.throttle.flush();
      const notice = readNotice(sink.throttle.latest);
      if (notice !== null) opts.onNotice?.(notice);
      const command = commandOf(text);
      return {
        returnedRows: sink.columns !== null,
        rowsAffected: command === 'INSERT' ? (written(sink.lastProgress) ?? written(answer.summary)) : null,
        command,
        lastInsertId: null,
      };
    } catch (error) {
      // Rejects at once: the kill a stop sent finishes in the background (review of #511, L1). A statement the
      // driver stopped reading for its own reasons (a value's shape, the line cap, the format) may still run, read or
      // write, so it is killed too (L2); one whose error the server sent has ended there.
      const cause = running.reason;
      if (cause === null && answered && !(error instanceof ClickHouseError)) void running.stop('cancel');
      throw clickhouseError(error, {
        sql: bound.sql === text ? text : null,
        password,
        ...(cause === null ? {} : { cause }),
      });
    } finally {
      if (timer !== null) clearTimeout(timer);
      opts.signal.removeEventListener('abort', onAbort);
      this.running.delete(running);
    }
  }
}
