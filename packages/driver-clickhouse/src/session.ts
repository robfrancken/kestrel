import { suiteError } from '@suite/contracts';
import type {
  DriverSession,
  ExecuteOptions,
  ExecuteResult,
  Introspector,
  ServerInfo,
} from '@suite/driver-api';
import { classify, quoteIdentifier, splitStatements, tokenize } from '@suite/sql-tools';

import { bindParams, escapeParam, type Bound } from './bind';
import type { ChClient } from './client';
import { clickhouseError } from './errors';
import { readNotice } from './progress';
import { assertReadOnlyAllowed } from './read-only';
import { ResultSink } from './result';
import { Running } from './running';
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

const NOT_YET = () => Promise.reject(suiteError('UNSUPPORTED', 'ClickHouse introspection isn’t built yet.'));
/** PR 4 builds the introspection on `run`; until then every catalog call says so. */
const UNBUILT: Introspector = {
  databases: NOT_YET,
  schemas: NOT_YET,
  objects: NOT_YET,
  table: NOT_YET,
  ddl: NOT_YET,
  completion: NOT_YET,
  types: NOT_YET,
  estimateCount: NOT_YET,
};

const formatError = () =>
  suiteError(
    'QUERY_ERROR',
    'This statement asks for its own output format, which the results grid can’t read.',
    {
      hint: 'Remove the FORMAT clause; Export writes CSV, JSON and other formats.',
    },
  );

/** Statements whose second word names what they act on: `ALTER TABLE`, `CREATE VIEW`. */
const TWO_WORDS = new Set([
  'CREATE',
  'DROP',
  'ALTER',
  'RENAME',
  'TRUNCATE',
  'ATTACH',
  'DETACH',
  'EXCHANGE',
  'UNDROP',
]);

export function commandOf(sql: string): string | null {
  const words = tokenize(sql, 'clickhouse')
    .filter((t) => t.type === 'keyword' || t.type === 'identifier')
    .slice(0, 4)
    .map((t) => t.text.toUpperCase())
    .filter(
      (word, i, all) =>
        !(word === 'OR' && all[i + 1] === 'REPLACE') && !(word === 'REPLACE' && all[i - 1] === 'OR'),
    );
  const [first, second] = words;
  if (first === undefined) return null;
  return TWO_WORDS.has(first) && second !== undefined ? `${first} ${second}` : first;
}

/** One statement, without its trailing `;` or `\G`. */
function oneStatement(sql: string): string {
  const pieces = splitStatements(sql, 'clickhouse');
  if (pieces.length > 1) throw suiteError('QUERY_ERROR', 'Run one statement at a time');
  return pieces[0]?.text ?? sql;
}

const written = (line: Record<string, string> | null | undefined): number | null => {
  const rows = Number(line?.written_rows);
  return line?.written_rows === undefined || !Number.isFinite(rows) ? null : rows;
};

const DONE = { returnedRows: false, rowsAffected: null, lastInsertId: null } as const;

export class ClickhouseSession implements DriverSession {
  readonly server: ServerInfo;
  readonly backendId = null;
  readonly introspector: Introspector = UNBUILT;
  readonly state: SessionState;
  private closed = false;
  private readonly running = new Set<Running>();
  private readonly requests = new Set<AbortController>();
  private warnings: string[];

  constructor(private readonly deps: SessionDeps) {
    this.server = deps.server;
    this.state = deps.state;
    this.warnings = deps.warnings ?? [];
  }

  async execute(sql: string, opts: ExecuteOptions): Promise<ExecuteResult> {
    this.assertOpen();
    for (const warning of this.warnings.splice(0)) opts.onNotice?.(warning);
    const text = oneStatement(sql);
    if (this.state.readOnly) assertReadOnlyAllowed(text, this.state.outsideFunctions);
    const intercept = interceptOf(text);
    if (intercept !== null) return this.handle(intercept, text, opts);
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
      await readLines(answer.body, {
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
    try {
      const answer = await client.exec(bound.sql, {
        queryId: running.queryId,
        settings: this.state.requestSettings(owned, kind),
        params: bound.params,
        role: this.state.role,
        signal: running.controller.signal,
      });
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
      const cause = running.reason;
      if (cause !== null) await running.stop(cause);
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
