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
import { STARTUP_SQL_MAX_STATEMENTS } from '@suite/sql-tools';

import type { EventBus, InternalSessionKey, SafetyGate } from '../services';
import type { AppStore } from '../store/types';
import { asSuiteError } from './managed-session';
import { summarize } from './safety';
import { readOnlyStatements } from './session-read-only';

// Startup SQL (database 1.x §7.1, §7.3, CONN-11). Every driver session the runtime opens comes from the opener here:
// meta, browse, each tab's and job's, and each transparent reconnect of them. The query runner's short-lived cancel
// connection doesn't: it connects from `connector.params` directly.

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

const refused = (): SuiteErrorException =>
  suiteError('READ_ONLY_VIOLATION', 'Startup SQL may only change session settings or read');

const tooMany = (): SuiteErrorException =>
  suiteError('INVALID_INPUT', `Startup SQL may have at most ${STARTUP_SQL_MAX_STATEMENTS} statements`, {
    hint: HINT,
  });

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

/**
 * The opener every runtime session goes through (§7.3). Each call connects, then runs the connection's startup SQL,
 * read from the store now so a saved change reaches only the sessions opened after it: every statement is checked by
 * the safety gate (origin `startup`) before any runs, then each runs on the raw driver session within
 * `connections.connectTimeoutSeconds`, as one `console.entry`, its rows read and dropped. At level readOnly the
 * engine's read-only statements follow (defence in depth against a classifier miss). A failure closes the driver
 * session and throws "Startup SQL, statement N: …" with the original code; the caller then applies the window's
 * database and schema, so the user's explicit choice wins.
 */
export function createSessionOpener(deps: SessionOpenerDeps): SessionOpener {
  const { config, descriptor, store, safety, events } = deps;
  const now = deps.now ?? (() => performance.now());
  const switchReadOnly = readOnlyStatements(config.engine);

  const record = (key: InternalSessionKey, entry: Omit<ConsoleEntry, 'id' | 'connectionId' | 'sessionKey'>) =>
    events.broadcast('console.entry', {
      id: randomUUID(),
      connectionId: config.id,
      sessionKey: key,
      ...entry,
    });

  /** Throws unless the gate allows every statement; nothing has run yet. Anything but `allowed` is a refusal. */
  async function admit(key: InternalSessionKey, statements: StatementSummary[]): Promise<void> {
    // The gate checks one statement at a time here, so the count is checked first (connections.save checks it too).
    if (statements.length > STARTUP_SQL_MAX_STATEMENTS) throw tooMany();
    for (const [at, statement] of statements.entries()) {
      let verdict: Awaited<ReturnType<SafetyGate['check']>>;
      try {
        verdict = await safety.check({
          connectionId: config.id,
          sessionKey: key,
          statements: [statement],
          origin: 'startup',
        });
      } catch (error) {
        throw statementFailure(asSuiteError(error), at + 1);
      }
      if (!('allowed' in verdict) || verdict.allowed !== true) throw statementFailure(refused(), at + 1);
    }
  }

  /** Runs one statement on the raw driver session, reading and dropping its rows, and records it. */
  async function execute(
    driver: DriverSession,
    key: InternalSessionKey,
    origin: SafetyOrigin,
    sql: string,
    within: { signal: AbortSignal; timedOut: () => SuiteErrorException | null },
  ): Promise<void> {
    const startedAt = new Date().toISOString();
    const started = now();
    const stop = new AbortController();
    let rows = 0;
    const entry = (outcome: Pick<ConsoleEntry, 'status' | 'rowCount' | 'rowsAffected' | 'error'>): void =>
      record(key, { origin, sql, startedAt, durationMs: Math.round(now() - started), ...outcome });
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

  /** The startup statements, then read-only again at level readOnly, all within the connect timeout. */
  async function start(
    driver: DriverSession,
    key: InternalSessionKey,
    statements: StatementSummary[],
    openedReadOnly: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const seconds = store.settings.get()['connections.connectTimeoutSeconds'];
    const timer = new AbortController();
    const timeout = setTimeout(() => timer.abort(), seconds * 1000);
    const within = {
      signal: AbortSignal.any([signal, timer.signal]),
      timedOut: () =>
        timer.signal.aborted ? suiteError('TIMEOUT', `The statement ran longer than ${seconds} s`) : null,
    };
    try {
      for (const [at, statement] of statements.entries()) {
        try {
          await execute(driver, key, 'startup', statement.sql, within);
        } catch (error) {
          throw statementFailure(asSuiteError(error), at + 1);
        }
      }
      // Logged like the managed session's own switch (managed-session.ts followReadOnly).
      if (deps.readOnly())
        for (const sql of switchReadOnly?.(true, openedReadOnly) ?? [])
          await execute(driver, key, 'app', sql, within);
    } finally {
      clearTimeout(timeout);
    }
  }

  return async (key, database, signal) => {
    // Read in the same tick as connect() builds its params: the mode this driver has.
    const openedReadOnly = deps.readOnly();
    const driver = await deps.connect(database, signal);
    const sql = store.connections.get(config.id)?.startupSql ?? '';
    if (sql.trim() === '') return driver;
    try {
      const statements = summarize(sql, descriptor.createDialect(driver.server).sqlToolsDialect);
      if (statements.length === 0) return driver;
      await admit(key, statements);
      await start(driver, key, statements, openedReadOnly, signal);
      return driver;
    } catch (error) {
      await driver.close().catch(() => undefined);
      throw asSuiteError(error);
    }
  };
}
