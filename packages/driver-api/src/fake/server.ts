import { suiteError, type CellValue, type SuiteError } from '@suite/contracts';

import { newDatabase, tableKey, type FakeDatabase } from './tables';

/** What a FakeDriver session needs from its server. Tests drive failures and latency through it. */
export interface FakeServerOptions {
  /** The password every connection must send; null accepts any. Default null. */
  password: string | null;
  /** Added before every connect and execute. Default 0. */
  latencyMs: number;
  /** Reported as the server version. Default 'Fake 1.0'. */
  version: string;
}

/** A session as the server sees it: enough to cancel it or drop it. */
export interface FakeSessionHandle {
  readonly backendId: string;
  readonly database: string | null;
  cancelRunning(error: SuiteError): boolean;
  drop(error: SuiteError): void;
}

/**
 * The in-memory "database server" behind a FakeDriver: its databases, open sessions and test knobs. Exposed to
 * tests so they can inspect data, add latency, inject failures and simulate a lost connection.
 */
export class FakeServer {
  readonly databases = new Map<string, FakeDatabase>();
  readonly options: FakeServerOptions;
  /** Injected failures. `connect` fails the next connect once; `execute` is asked about every statement. */
  readonly failures: { connect: SuiteError | null; execute: ((sql: string) => SuiteError | null) | null } = {
    connect: null,
    execute: null,
  };
  private readonly sessions = new Map<string, FakeSessionHandle>();
  private nextBackendId = 1000;

  constructor(options: Partial<FakeServerOptions> & { databases?: string[] } = {}) {
    this.options = {
      password: options.password ?? null,
      latencyMs: options.latencyMs ?? 0,
      version: options.version ?? 'Fake 1.0',
    };
    for (const name of options.databases ?? ['postgres']) this.databases.set(name, newDatabase());
  }

  database(name: string | null): FakeDatabase {
    if (name === null)
      throw suiteError('QUERY_ERROR', 'FakeDriver: this session has no database', { engineCode: '3D000' });
    const db = this.databases.get(name);
    if (!db) throw suiteError('QUERY_ERROR', `database "${name}" does not exist`, { engineCode: '3D000' });
    return db;
  }

  /** The rows of a table, for assertions. */
  rows(database: string, schema: string, name: string): CellValue[][] | null {
    return structuredClone(
      this.databases.get(database)?.tables.get(tableKey({ schema, name }))?.rows ?? null,
    );
  }

  newBackendId(): string {
    return String(this.nextBackendId++);
  }

  register(session: FakeSessionHandle): void {
    this.sessions.set(session.backendId, session);
  }

  unregister(backendId: string): void {
    this.sessions.delete(backendId);
  }

  session(backendId: string): FakeSessionHandle | undefined {
    return this.sessions.get(backendId);
  }

  /** How many sessions are open. */
  openSessions(): number {
    return this.sessions.size;
  }

  /** Whether any open session other than `except` uses `database`. */
  inUse(database: string, except: string): boolean {
    return [...this.sessions.values()].some((s) => s.database === database && s.backendId !== except);
  }

  /** Simulates the server going away: every session dies and running statements fail with CONNECTION_LOST. */
  dropAllSessions(): void {
    const error = suiteError('CONNECTION_LOST', 'terminating connection due to administrator command', {
      engineCode: '57P01',
      retryable: true,
    });
    for (const session of [...this.sessions.values()]) session.drop(error);
  }
}
