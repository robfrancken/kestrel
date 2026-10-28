import { randomUUID } from 'node:crypto';

import {
  suiteError,
  SuiteErrorException,
  toPlainSuiteError,
  type ConnectionConfig,
  type ConsoleEntry,
  type SafetyOrigin,
  type StatementSummary,
} from '@suite/contracts';
import type { DriverDescriptor, DriverSession } from '@suite/driver-api';
import {
  countStatements,
  STARTUP_SQL_MAX_STATEMENTS,
  startupProblems,
  type SqlDialect,
  type StartupProblemReason,
} from '@suite/sql-tools';

import type { EventBus, InternalSessionKey, SafetyGate } from '../services';
import type { AppStore } from '../store/types';
import { asSuiteError } from './managed-session';
import { summarize } from './safety';
import { readOnlyStatements } from './session-read-only';

// Startup SQL (database 1.x §7.1, §7.3, CONN-11). Every driver session the runtime opens comes from the opener here:
// meta, browse, each tab's and job's, and each transparent reconnect of them. The query runner's short-lived cancel
// connection doesn't: it connects from `connector.params` directly. Test connection runs a draft's startup SQL with
// the same runner, checked by the startup rule itself, and logs it to a saved connection's console as session `test`.

/** More rows than this from one startup statement fails the session's open (§7.1). */
export const STARTUP_MAX_ROWS = 1_000;

const HINT = "Edit the connection's startup SQL";
/** Rows per batch while reading a startup statement's rows, which are dropped. */
const BATCH_SIZE = 100;

export interface SessionOpenerDeps {
  config: Pick<ConnectionConfig, 'id' | 'engine'>;
  descriptor: DriverDescriptor;
  store: Pick<AppStore, 'connections' | 'settings'>;
  safety: SafetyGate;
  events: EventBus;
  /** A driver session signed in with the current credentials (the AUTH_FAILED re-run included). */
  connect(database: string | null, signal: AbortSignal): Promise<DriverSession>;
  /** Whether the connection's effective level is readOnly now (SAFE-3). */
  readOnly(): boolean;
  now?: () => number;
}

/** Opens a driver session for a session key; see createSessionOpener. */
export type SessionOpener = (
  key: InternalSessionKey,
  database: string | null,
  signal: AbortSignal,
) => Promise<DriverSession>;

const refused = (message = 'Startup SQL may only change session settings or read'): SuiteErrorException =>
  suiteError('READ_ONLY_VIOLATION', message);

const tooMany = (): SuiteErrorException =>
  suiteError('INVALID_INPUT', `Startup SQL may have at most ${STARTUP_SQL_MAX_STATEMENTS} statements`, {
    hint: HINT,
  });

/** The startup rule's statement reasons in words (§7.3), besides the general refusal. */
const REFUSALS: Partial<Record<StartupProblemReason, string>> = {
  disablesReadOnly: "Startup SQL can't turn read-only mode off",
  changesServer: "Startup SQL may change this session's settings only, not the server's",
  switchesDatabase: "Startup SQL can't switch databases; choose the connection's database instead",
  executableComment: "Startup SQL can't contain executable comments (/*! … */ or /*M! … */)",
  backslash:
    "Startup SQL can't contain a backslash on this engine: the server's settings decide whether it escapes a quote",
  unsafeCharset:
    "Startup SQL can't set a character set that breaks the escaping of quotes (big5, cp932, gb18030, gbk or sjis), or one it can't read as a name",
};

const tooLarge = (): SuiteErrorException =>
  suiteError('INVALID_INPUT', "Startup statements mustn't return large results");

/** Statement `n` (1-based) failed: its error, keeping the code, prefixed with the statement number. */
function statementFailure(error: SuiteErrorException, n: number): SuiteErrorException {
  const plain = toPlainSuiteError(error);
  // A position would point into the statement, not into anything the window shows.
  delete plain.position;
  return new SuiteErrorException({
    ...plain,
    message: `Startup SQL, statement ${n}: ${plain.message}`,
    hint: HINT,
  });
}

/** One startup statement as it ran, for the console. */
export type StartupEntry = Pick<
  ConsoleEntry,
  'origin' | 'sql' | 'startedAt' | 'durationMs' | 'status' | 'rowCount' | 'rowsAffected' | 'error'
>;

/** Records each startup statement (and each re-apply after it) as one `console.entry` of a connection's session. */
export const startupRecorder =
  (events: EventBus, connectionId: string, sessionKey: string) =>
  (entry: StartupEntry): void =>
    events.broadcast('console.entry', { id: randomUUID(), connectionId, sessionKey, ...entry });

/** Throws unless `statement` may run; the runner numbers its error. */
export type StartupCheck = (statement: StatementSummary) => Promise<void> | void;

export interface StartupRunOptions {
  dialect: SqlDialect;
  /** Asked for every statement before any runs. */
  check: StartupCheck;
  /** `connections.connectTimeoutSeconds`: the limit for all the statements together. */
  timeoutSeconds: number;
  signal: AbortSignal;
  /** Each statement that ran, whatever its outcome; nothing is recorded without it. */
  record?: (entry: StartupEntry) => void;
  /** Statements to run after each startup statement, with origin `app` and unnumbered; asked after each one ran. */
  afterEach?: () => readonly string[];
  now?: () => number;
}

/**
 * The check without a stored connection for the gate (Test connection's draft): the startup rule itself (§7.3),
 * whose refusal names its reason.
 */
export const startupRule =
  (dialect: SqlDialect): StartupCheck =>
  (statement) => {
    const problem = startupProblems(statement.sql, dialect)[0];
    if (problem) throw refused(REFUSALS[problem.reason]);
  };

/**
 * The per-statement re-apply for a readOnly session (defence in depth against a classifier miss: a statement can't lift
 * its own transaction's read-only, so the next one can't write either). `readOnly` is asked after each statement;
 * `openedReadOnly` is the mode the driver was connected with.
 */
export function reapplyReadOnly(
  engine: ConnectionConfig['engine'],
  readOnly: () => boolean,
  openedReadOnly: boolean,
): () => readonly string[] {
  const switchReadOnly = readOnlyStatements(engine);
  return () => (readOnly() ? (switchReadOnly?.(true, openedReadOnly) ?? []) : []);
}

/** Runs one statement on the raw driver session, reading and dropping its rows, and records it. */
async function execute(
  driver: DriverSession,
  origin: SafetyOrigin,
  sql: string,
  within: { signal: AbortSignal; timedOut: () => SuiteErrorException | null },
  options: Pick<StartupRunOptions, 'record' | 'now'>,
): Promise<void> {
  const now = options.now ?? (() => performance.now());
  const startedAt = new Date().toISOString();
  const started = now();
  const stop = new AbortController();
  let rows = 0;
  const entry = (outcome: Pick<ConsoleEntry, 'status' | 'rowCount' | 'rowsAffected' | 'error'>): void =>
    options.record?.({ origin, sql, startedAt, durationMs: Math.round(now() - started), ...outcome });
  try {
    const result = await driver.execute(sql, {
      signal: AbortSignal.any([within.signal, stop.signal]),
      batchSize: BATCH_SIZE,
      onColumns: () => undefined,
      onRows: (batch) => {
        rows += batch.length;
        if (rows > STARTUP_MAX_ROWS) stop.abort();
        return Promise.resolve();
      },
    });
    if (rows > STARTUP_MAX_ROWS) throw tooLarge();
    entry({
      status: 'ok',
      rowCount: result.returnedRows ? rows : null,
      rowsAffected: result.rowsAffected,
      error: null,
    });
  } catch (error) {
    const failure = rows > STARTUP_MAX_ROWS ? tooLarge() : (within.timedOut() ?? asSuiteError(error));
    entry({
      status: failure.code === 'CANCELLED' ? 'cancelled' : 'error',
      rowCount: null,
      rowsAffected: null,
      error: failure.message,
    });
    throw failure;
  }
}

/**
 * Runs `sql`'s startup statements on `driver` (§7.1, §7.3) and returns how many there were. At most 20, each one
 * checked before any runs; then each runs on the raw driver session, its rows read and dropped (more than 1,000 fail
 * it), each followed by `afterEach`'s statements, all within `timeoutSeconds`. A failure throws "Startup SQL,
 * statement N: …" with the original code; the caller closes the driver session.
 */
export async function runStartupSql(
  driver: DriverSession,
  sql: string,
  options: StartupRunOptions,
): Promise<number> {
  const statements = summarize(sql, options.dialect);
  if (statements.length === 0) return 0;
  // The check sees one statement at a time, so the count is checked first (connections.save checks it too). It counts
  // statements, not pieces: a T-SQL batch holds several (WP 5.3).
  if (countStatements(sql, options.dialect) > STARTUP_SQL_MAX_STATEMENTS) throw tooMany();
  for (const [at, statement] of statements.entries()) {
    try {
      await options.check(statement);
    } catch (error) {
      throw statementFailure(asSuiteError(error), at + 1);
    }
  }
  const seconds = options.timeoutSeconds;
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), seconds * 1000);
  const within = {
    signal: AbortSignal.any([options.signal, timer.signal]),
    timedOut: () =>
      timer.signal.aborted ? suiteError('TIMEOUT', `The statement ran longer than ${seconds} s`) : null,
  };
  try {
    for (const [at, statement] of statements.entries()) {
      try {
        await execute(driver, 'startup', statement.sql, within, options);
      } catch (error) {
        throw statementFailure(asSuiteError(error), at + 1);
      }
      for (const after of options.afterEach?.() ?? []) await execute(driver, 'app', after, within, options);
    }
  } finally {
    clearTimeout(timeout);
  }
  return statements.length;
}

/**
 * The opener every runtime session goes through (§7.3). Each call connects, then runs the connection's startup SQL,
 * read from the store now so a saved change reaches only the sessions opened after it: every statement is checked by
 * the safety gate (origin `startup`) before any runs, then each runs within `connections.connectTimeoutSeconds`, as
 * one `console.entry`. At level readOnly the engine's read-only statements follow each one (defence in depth against
 * a classifier miss: a statement can't lift its own transaction's read-only, so the next one can't write either). A
 * failure closes the driver session and throws "Startup SQL, statement N: …" with the original code; the caller then
 * applies the window's database and schema, so the user's explicit choice wins.
 */
export function createSessionOpener(deps: SessionOpenerDeps): SessionOpener {
  const { config, descriptor, store, safety, events } = deps;

  /** The gate's verdict for the session `key` opens; anything but `allowed` is a refusal. */
  const admit =
    (key: InternalSessionKey): StartupCheck =>
    async (statement) => {
      const verdict = await safety.check({
        connectionId: config.id,
        sessionKey: key,
        statements: [statement],
        origin: 'startup',
      });
      if (!('allowed' in verdict) || verdict.allowed !== true) throw refused();
    };

  return async (key, database, signal) => {
    // Read in the same tick as connect() builds its params: the mode this driver has.
    const openedReadOnly = deps.readOnly();
    const driver = await deps.connect(database, signal);
    try {
      const sql = store.connections.get(config.id)?.startupSql ?? '';
      if (sql.trim() === '') return driver;
      await runStartupSql(driver, sql, {
        dialect: descriptor.createDialect(driver.server).sqlToolsDialect,
        check: admit(key),
        timeoutSeconds: store.settings.get()['connections.connectTimeoutSeconds'],
        signal,
        record: startupRecorder(events, config.id, key),
        // Logged like the managed session's own switch (managed-session.ts followReadOnly).
        afterEach: reapplyReadOnly(config.engine, () => deps.readOnly(), openedReadOnly),
        ...(deps.now ? { now: deps.now } : {}),
      });
      return driver;
    } catch (error) {
      await driver.close().catch(() => undefined);
      throw asSuiteError(error);
    }
  };
}
