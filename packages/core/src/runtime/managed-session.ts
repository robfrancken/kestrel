import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import {
  suiteError,
  SuiteErrorException,
  isSuiteError,
  toPlainSuiteError,
  type ConsoleEntry,
  type SafetyOrigin,
  type SessionKey,
  type SessionState,
} from '@suite/contracts';
import {
  reportStatement,
  type Dialect,
  type DriverSession,
  type ExecuteOptions,
  type ExecuteResult,
  type IntrospectionStatement,
  type IntrospectOptions,
  type Introspector,
  type ServerInfo,
} from '@suite/driver-api';

import type { ConsoleEntryText, EventBus, InternalSessionKey, ManagedSession, SlotStart } from '../services';
import type { ReadOnlyStatements } from './session-read-only';

type Transaction = SessionState['transaction'];

export interface ManagedSessionDeps {
  connectionId: string;
  key: InternalSessionKey;
  /** The database the session is bound to (or switched to). */
  database: string | null;
  schema?: string | null;
  driver: DriverSession;
  /**
   * Opens a replacement driver session after the connection dropped (same params, same database), through the
   * session opener, so it runs the startup SQL again (database 1.x §7.3).
   */
  connect(): Promise<DriverSession>;
  /** The engine's dialect for a driver session's server facts (DriverDescriptor.createDialect). */
  createDialect(server: ServerInfo): Dialect;
  events: EventBus;
  now?: () => number;
  /** Whether the session should be read-only now (the connection's effective level); checked before each statement. */
  readOnly?: () => boolean;
  /** The statements that switch it (session-read-only.ts); null, or a null answer, reconnects the session. */
  readOnlyStatements?: ReadOnlyStatements | null;
  /** The read-only mode `driver` was connected with. Default: `readOnly()` now. */
  initialReadOnly?: boolean;
}

/** What `RuntimeSession.exclusive` hands its callback besides the driver session. */
export interface SlotTools {
  /** For driver calls that report their statements (`reportStatement`): each becomes a console entry. */
  opts: IntrospectOptions;
  /**
   * Runs a statement of the caller's own (BEGIN, SAVEPOINT, ROLLBACK) on the driver, recorded the same way. Rejects
   * with a SuiteError; INTERNAL once the slot has ended, without sending anything.
   */
  exec: (sql: string, signal: AbortSignal) => Promise<void>;
}

/** A ManagedSession with what the connection runtime needs to pool, configure and close it. */
export interface RuntimeSession extends ManagedSession {
  readonly lastUsedAt: number;
  /** The live driver session (for cancel); replaced after a reconnect. */
  readonly driver: DriverSession;
  /**
   * Runs introspection with origin `app` (acceptance criterion 10, SQL-12): each catalog statement the driver reports
   * becomes a console entry headed `-- <label>`; a driver that reports none gets one `-- <label>` entry.
   */
  introspect<T>(label: string, run: (introspector: Introspector) => Promise<T>): Promise<T>;
  /**
   * Runs `run` in one queue slot, after the alive and read-only checks every statement gets, so no other statement
   * of the session comes between its steps (WP 5.9: EXPLAIN ANALYZE inside a transaction it rolls back). Statements
   * the driver reports through `tools.opts`, and those `tools.exec` runs, become console entries with `origin`. The
   * transaction state is read afterwards, as `execute` does. `opts.onStart` is told when the slot starts, as for
   * `execute`; `opts.agent` names the MCP client on each entry (WP 5.18).
   *
   * `run` must use only `driver` and `tools`: any method of this session called inside it queues behind the slot,
   * which waits for `run`, so the tab deadlocks.
   */
  exclusive<T>(
    origin: SafetyOrigin,
    run: (driver: DriverSession, tools: SlotTools) => Promise<T>,
    opts?: { onStart?: SlotStart; agent?: string },
  ): Promise<T>;
  /** Not busy and not inside a transaction: safe to close for the LRU limit. */
  isIdle(): boolean;
  isClosed(): boolean;
  useDatabase(name: string): Promise<void>;
  setSchema(name: string): Promise<void>;
  /** Ends an open transaction as asked (otherwise the server rolls it back), then closes. */
  close(transaction?: 'commit' | 'rollback'): Promise<void>;
}

const noCounts = (): Pick<ConsoleEntry, 'rowCount' | 'rowsAffected'> => ({
  rowCount: null,
  rowsAffected: null,
});

/** Options for a statement the app sends for its effect alone: its rows, if any, are dropped. */
const discarding = (signal: AbortSignal = new AbortController().signal): ExecuteOptions => ({
  signal,
  batchSize: 1,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

/** `introspector` with `opts` passed to every call. */
const reportingIntrospector = (introspector: Introspector, opts: IntrospectOptions): Introspector => ({
  databases: () => introspector.databases(opts),
  schemas: (database) => introspector.schemas(database, opts),
  objects: (scope, kinds) => introspector.objects(scope, kinds, opts),
  table: (ref) => introspector.table(ref, opts),
  ddl: (ref) => introspector.ddl(ref, opts),
  completion: (scope) => introspector.completion(scope, opts),
  types: (database) => introspector.types(database, opts),
  estimateCount: (ref) => introspector.estimateCount(ref, opts),
});

/** Inside a transaction, an aborted one included. */
export const inTransaction = (state: Transaction): boolean => state === 'active' || state === 'failed';

/** What an error the driver didn't map says instead of its own text. */
const DRIVER_FAILED = 'The database driver failed unexpectedly';

/** Errors keep their SuiteError shape; anything else becomes INTERNAL, so its text (which may hold secrets) is dropped. */
export function asSuiteError(error: unknown): SuiteErrorException {
  if (error instanceof SuiteErrorException) return error;
  if (isSuiteError(error)) return new SuiteErrorException(toPlainSuiteError(error));
  return suiteError('INTERNAL', DRIVER_FAILED);
}

/**
 * One live session of an open connection (spec 01 §4.1, 02 §6.3). Statements run one at a time through a queue;
 * each one is recorded as `console.entry`. A dropped connection is replaced on the next use when the session was
 * idle; inside a transaction the loss is reported once as CONNECTION_LOST and never retried.
 */
export function createManagedSession(deps: ManagedSessionDeps): RuntimeSession {
  const { connectionId, key, events } = deps;
  const now = deps.now ?? (() => performance.now());
  let driver = deps.driver;
  let database = deps.database;
  let schema = deps.schema ?? null;
  let switchedDatabase: string | null = null;
  let schemaSet = false;
  let queue: Promise<unknown> = Promise.resolve();
  let pending = 0;
  let lastTransaction: Transaction = driver.transactionState();
  let lastUsedAt = Date.now();
  let closed = false;
  /** The read-only mode the driver session has: from its connect params, then from switching it. */
  let readOnly = deps.initialReadOnly ?? deps.readOnly?.() ?? false;
  /** The mode the current driver was connected with (a SQLite file opened read-only can't be switched back). */
  let openedReadOnly = readOnly;
  /** The dialect of the server facts it was built from; see `dialect()`. */
  let built: { server: ServerInfo; dialect: Dialect } | null = null;

  const record = (entry: Omit<ConsoleEntry, 'id' | 'connectionId' | 'sessionKey'>): void =>
    events.broadcast('console.entry', { id: randomUUID(), connectionId, sessionKey: key, ...entry });

  /** Before a statement: replaces a dead connection, or reports the transaction it took with it. */
  const ensureAlive = async (): Promise<void> => {
    if (closed) throw suiteError('NOT_FOUND', `Session ${key} is closed`);
    if (driver.isAlive()) return followReadOnly();
    if (inTransaction(lastTransaction)) {
      lastTransaction = 'idle';
      // Closed now, so the server ends its transaction and locks instead of holding them until it times out (#442).
      await driver.close().catch(() => undefined);
      throw lostTransaction();
    }
    await reconnect();
  };

  /**
   * A fresh driver session from the connect params of now, back on the database and schema this one had. The old one
   * is closed first, dead or not, so the server drops what it held (#442). A failed reconnect leaves a closed driver;
   * the next statement reconnects it through ensureAlive.
   */
  const reconnect = async (): Promise<void> => {
    await driver.close().catch(() => undefined);
    // Read in the same tick as connect() builds its params, so the two agree.
    readOnly = deps.readOnly?.() ?? readOnly;
    openedReadOnly = readOnly;
    driver = await deps.connect();
    if (switchedDatabase !== null && driver.useDatabase) await driver.useDatabase(switchedDatabase);
    if (schemaSet && schema !== null && driver.setSchema) await driver.setSchema(schema);
    lastTransaction = driver.transactionState();
  };

  /**
   * Before a statement: brings the session to the connection's read-only mode when it changed (spec 01 §4.5 item 6).
   * The switch is logged like any statement the app sends. It waits for the end of a transaction: a rollback would
   * undo a SET made inside it, an aborted one rejects it, and a reconnect would lose it. The safety gate keeps
   * blocking writes meanwhile.
   */
  const followReadOnly = async (): Promise<void> => {
    const wanted = deps.readOnly?.() ?? readOnly;
    if (wanted === readOnly || inTransaction(lastTransaction)) return;
    const statements = deps.readOnlyStatements?.(wanted, openedReadOnly) ?? null;
    if (statements === null) {
      await reconnect();
      return;
    }
    for (const sql of statements) {
      const startedAt = new Date().toISOString();
      const started = now();
      await driver.execute(sql, discarding());
      record({
        origin: 'app',
        sql,
        startedAt,
        durationMs: Math.round(now() - started),
        status: 'ok',
        rowCount: null,
        rowsAffected: null,
        error: null,
      });
    }
    readOnly = wanted;
    lastTransaction = driver.transactionState();
  };

  const lostTransaction = (): SuiteErrorException =>
    suiteError('CONNECTION_LOST', 'The connection was lost (transaction rolled back)', {
      hint: 'Run the transaction again.',
      retryable: true,
    });

  /** Runs `task` after everything queued before it; `onStart` is told when it starts (see SlotStart). */
  const enqueue = <T>(task: () => Promise<T>, onStart?: SlotStart): Promise<T> => {
    pending += 1;
    let settled = false;
    const start = (): Promise<T> => {
      onStart?.(() => !settled);
      return task();
    };
    const run = queue.then(start, start).finally(() => {
      settled = true;
      pending -= 1;
      lastUsedAt = Date.now();
    });
    queue = run.catch(() => undefined);
    return run;
  };

  const timed = async <T>(
    sql: string,
    origin: SafetyOrigin,
    run: () => Promise<T>,
    counts: (value: T) => Pick<ConsoleEntry, 'rowCount' | 'rowsAffected'>,
    /** Whether to record the entry, given whether `run` failed; introspection records its statements instead. */
    recorded: (failed: boolean) => boolean = () => true,
    /** The entry's error text, from the error's message (WP 5.13: secret-looking parameter values redacted). */
    errorText: (message: string) => string = (message) => message,
  ): Promise<T> => {
    const startedAt = new Date().toISOString();
    const started = now();
    try {
      await ensureAlive();
      const before = lastTransaction;
      let value: T;
      try {
        value = await run();
      } catch (error) {
        const failure = asSuiteError(error);
        lastTransaction = driver.isAlive() ? driver.transactionState() : 'idle';
        if (failure.code === 'CONNECTION_LOST' && inTransaction(before)) throw lostTransaction();
        throw failure;
      }
      lastTransaction = driver.transactionState();
      if (recorded(false))
        record({
          origin,
          sql,
          startedAt,
          durationMs: Math.round(now() - started),
          status: 'ok',
          ...counts(value),
          error: null,
        });
      return value;
    } catch (error) {
      const failure = asSuiteError(error);
      if (recorded(true))
        record({
          origin,
          sql,
          startedAt,
          durationMs: Math.round(now() - started),
          status: failure.code === 'CANCELLED' ? 'cancelled' : 'error',
          rowCount: null,
          rowsAffected: null,
          error: errorText(failure.message),
        });
      throw failure;
    }
  };

  /**
   * Runs one statement through the driver, counting rows for its console entry. `writtenFor` is the server facts the
   * statement was queued with: the app writes its SQL from dialect() just before, so when a reconnect or an earlier
   * statement has changed them (MySQL's sql_mode), the app's SQL isn't run on facts it wasn't written for (ROB-100).
   * They are compared by value: a reconnect brings a new, usually equal, copy.
   */
  const run = (
    sql: string,
    opts: ExecuteOptions & { origin: SafetyOrigin },
    writtenFor: ServerInfo,
    shown?: ConsoleEntryText,
  ): Promise<ExecuteResult> => {
    let rowCount = 0;
    return timed(
      shown?.sql ?? sql,
      opts.origin,
      () => {
        if (opts.origin === 'app' && !isDeepStrictEqual(driver.server, writtenFor))
          throw suiteError(
            'QUERY_ERROR',
            "The session's settings changed before the statement ran, so it wasn't run",
            {
              hint: 'Try again.',
              retryable: true,
            },
          );
        return driver.execute(sql, {
          ...opts,
          onRows: (rows) => {
            rowCount += rows.length;
            return opts.onRows(rows);
          },
        } satisfies ExecuteOptions);
      },
      (result: ExecuteResult) => ({
        rowCount: result.returnedRows ? rowCount : null,
        rowsAffected: result.rowsAffected,
      }),
      () => true,
      shown?.redact,
    );
  };

  /**
   * One queue slot for driver calls (`introspect`, `exclusive`). Statements reported through `opts`, and those `exec`
   * runs, become console entries with `origin`, each headed `-- <label>` when there is one; with a label, a call whose
   * driver reported nothing, or whose failure no statement shows, gets one entry for the label alone.
   */
  const slot = <T>(
    origin: SafetyOrigin,
    label: string | null,
    task: (driver: DriverSession, tools: SlotTools) => Promise<T>,
    onStart?: SlotStart,
    agent?: string,
  ): Promise<T> => {
    const statements: IntrospectionStatement[] = [];
    /** Error texts known to be mapped, so free of secrets: `exec`'s, and the call's own. */
    const mapped = new Set<string>();
    let ended = false;
    const flush = (failure: SuiteErrorException | null): void => {
      if (failure) mapped.add(failure.message);
      for (const statement of statements)
        record({
          origin,
          sql: label === null ? statement.sql : `-- ${label}\n${statement.sql}`,
          startedAt: statement.startedAt,
          durationMs: statement.durationMs,
          status: statement.status,
          rowCount: statement.rowCount,
          rowsAffected: null,
          // A driver reports its raw error text, which may hold secrets (a DSN): only a mapped text is shown, even
          // for a failure the call swallowed or one a later statement's error replaced.
          error: statement.error === null || mapped.has(statement.error) ? statement.error : DRIVER_FAILED,
          ...(agent === undefined ? {} : { agent }),
        });
    };
    const opts: IntrospectOptions = { onStatement: (statement) => statements.push(statement) };
    const exec = async (sql: string, signal: AbortSignal): Promise<void> => {
      // After the slot, the driver may already run the next statement of the queue.
      if (ended) throw suiteError('INTERNAL', 'The call this statement belonged to has ended');
      await reportStatement(
        opts,
        sql,
        () =>
          driver.execute(sql, discarding(signal)).catch((error: unknown) => {
            const failure = asSuiteError(error);
            mapped.add(failure.message);
            throw failure;
          }),
        () => null,
      );
    };
    const reported = async (): Promise<T> => {
      try {
        const value = await task(driver, { opts, exec });
        flush(null);
        return value;
      } catch (error) {
        flush(asSuiteError(error));
        throw error;
      } finally {
        ended = true;
      }
    };
    const labelled = (failed: boolean): boolean =>
      label !== null && (statements.length === 0 || (failed && statements.every((s) => s.status === 'ok')));
    return enqueue(() => timed(`-- ${label ?? ''}`, origin, reported, noCounts, labelled), onStart);
  };

  const session: RuntimeSession = {
    connectionId,
    key,
    get database() {
      return database;
    },
    get driver() {
      return driver;
    },
    get lastUsedAt() {
      return lastUsedAt;
    },

    execute(sql, { onStart, consoleEntry, ...opts }) {
      // The facts as the statement is queued, not as its caller took dialect(): app callers await the safety gate in
      // between (table/page.ts, table/count.ts, transfer/export/sources.ts). That gap is safe. App SQL runs on a job
      // session, which nothing else uses, or on `browse`, which runs only app reads, and no read changes sql_mode.
      // What's left is a reconnect by a statement queued earlier on `browse` just as the server's global sql_mode
      // changed; the statement is then still the one read the gate passed, as the driver sends one statement per
      // call, so a literal read differently can change the rows it returns, never what it does (ROB-107).
      const writtenFor = driver.server;
      return enqueue(() => run(sql, opts, writtenFor, consoleEntry), onStart);
    },

    dialect() {
      // A driver reads its facts again when a statement may have changed them, and a reconnect brings new ones.
      const server = driver.server;
      if (built?.server !== server) built = { server, dialect: deps.createDialect(server) };
      return built.dialect;
    },

    introspect(label, run) {
      return slot('app', label, (current, { opts }) =>
        run(reportingIntrospector(current.introspector, opts)),
      );
    },

    exclusive(origin, run, opts) {
      return slot(origin, null, run, opts?.onStart, opts?.agent);
    },

    state() {
      const open = !closed && driver.isAlive();
      return {
        connectionId,
        sessionKey: key as SessionKey,
        open,
        database,
        schema,
        transaction: open ? driver.transactionState() : 'idle',
        busy: pending > 0,
      };
    },

    isIdle: () => pending === 0 && !inTransaction(driver.isAlive() ? driver.transactionState() : 'idle'),
    isClosed: () => closed,

    // Switches are recorded in the console log too (SQL-12). The driver sends its own statement, which the core
    // doesn't see, so the entry names the switch.
    useDatabase(name) {
      return enqueue(() =>
        timed(
          `-- Use database ${name}`,
          'app',
          async () => {
            if (!driver.useDatabase)
              throw suiteError('UNSUPPORTED', 'This engine cannot switch databases in a session');
            await driver.useDatabase(name);
            database = name;
            switchedDatabase = name;
            schema = await driver.currentSchema();
            schemaSet = false;
          },
          noCounts,
        ),
      );
    },

    setSchema(name) {
      return enqueue(() =>
        timed(
          `-- Set schema ${name}`,
          'app',
          async () => {
            if (driver.setSchema) await driver.setSchema(name);
            else if (driver.useDatabase) {
              await driver.useDatabase(name);
              database = name;
              switchedDatabase = name;
            } else throw suiteError('UNSUPPORTED', 'This engine has no schemas');
            schema = name;
            schemaSet = driver.setSchema !== undefined;
          },
          noCounts,
        ),
      );
    },

    async close(transaction) {
      if (closed) return;
      if (transaction) {
        // Checked when its turn comes: the transaction state is only known once earlier statements finished.
        await enqueue(async () => {
          if (!driver.isAlive() || !inTransaction(driver.transactionState())) return;
          // COMMIT and ROLLBACK read the same on any server facts: written for the ones the session has now.
          await run(
            transaction === 'commit' ? 'COMMIT' : 'ROLLBACK',
            { ...discarding(), origin: 'app' },
            driver.server,
          );
        }).catch(() => undefined);
      }
      // A running statement is not waited for: closing the driver ends it (the server rolls back what it had).
      closed = true;
      await driver.close().catch(() => undefined);
    },
  };
  return session;
}
