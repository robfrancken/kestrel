import {
  suiteError,
  type BroadcastEvent,
  type CellValue,
  type ColumnMeta,
  type ConfirmationRequired,
  type ConnectionDraft,
  type ConnectionInfo,
  type DriverInfo,
  type EditableInfo,
  type EngineId,
  type EventPayload,
  type SuiteError,
  type SuiteErrorException,
  type JobInfo,
  type JobKind,
  type ObjectRef,
  type ResultInfo,
  type RoutedEvent,
  type SafeModeLevel,
  type SafetyOrigin,
  type SecretKey,
  type SessionKey,
  type SessionState,
  type SortSpec,
  type SslConfig,
  type StatementSummary,
  type TableStructure,
  type TestResult,
} from '@suite/contracts';
import type { Dialect, DriverDescriptor, ExecuteOptions, ExecuteResult } from '@suite/driver-api';
import type { MainClient, OriginPort } from '@suite/rpc';

import type { AppStore } from './store/types';

// Spec 02 §6.2–6.3: the core's internal services. Several WPs build parts of the core in parallel, so these
// interfaces are frozen here; runtime/, jobs/ and store/index.ts start as stubs that their owners replace.

export type { MainClient, OriginPort };

/** Structured, redacting logger (spec 01 §4.10). `fields` must never hold secrets; known secret keys are redacted. */
export interface Logger {
  error(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  debug(message: string, fields?: Record<string, unknown>): void;
}

/** Where the core keeps its files (spec 01 §8). */
export interface CorePaths {
  dataDir: string;
  tempDir: string;
  logsDir: string;
  /** The app's install and resources folders, from main: SQL files can't lead into them. None in tests and the browser. */
  appDirs?: readonly string[];
}

export interface SecretBroker {
  /** Stored secret (decrypted via main) or, per policy / when missing, a prompt to the origin window. null = none needed. */
  get(connectionId: string, key: SecretKey, origin: OriginPort): Promise<string | null>;
  /** Encrypt via main; used by connections.save and imports. */
  encrypt(plaintext: string): Promise<{ ciphertext: string; backend: string }>;
  status(): Promise<{ available: boolean; backend: string; weak: boolean }>;
}

export interface CoreServices {
  store: AppStore;
  secrets: SecretBroker;
  /** Typed client for `main.*` (spec 02 §5.21). */
  main: MainClient;
  drivers: DriverRegistry;
  connections: ConnectionManager;
  results: ResultStore;
  safety: SafetyGate;
  /** Implemented by WP 2.5; the stub rejects UNSUPPORTED. */
  jobs: JobManager;
  events: EventBus;
  logger: Logger;
  paths: CorePaths;
}

export interface DriverRegistry {
  list(): DriverInfo[];
  /** Throws UNSUPPORTED for an engine no driver provides. */
  get(engine: EngineId): DriverDescriptor;
}

export type InternalSessionKey = SessionKey | 'meta' | `job:${string}`;

export interface ConnectionManager {
  open(connectionId: string, origin: OriginPort): Promise<ConnectionInfo>;
  close(connectionId: string, origin: OriginPort): Promise<void>;
  info(connectionId: string): ConnectionInfo | null;
  test(draft: ConnectionDraft, origin: OriginPort): Promise<TestResult>;
  session(
    connectionId: string,
    key: InternalSessionKey,
    opts?: { database?: string | null },
  ): Promise<ManagedSession>;
  closeSession(
    connectionId: string,
    key: InternalSessionKey,
    transaction?: 'commit' | 'rollback',
  ): Promise<void>;
  /**
   * The connection's dialect: meta's, read after its startup SQL and again after it reconnects. It is for what reads
   * the same on every session (quoting, statement splitting, the type catalog), for checking SQL that a job writes
   * again for its own session, and for the code applet's inlined queries, which check their literals under both
   * readings. SQL that runs on a session takes that session's dialect (ManagedSession.dialect). SQL text written to
   * run in another session or client (copied or exported INSERTs) takes the engine's dialect for no session
   * (portableDialect in transfer/common.ts), whose literals read the same under every session setting (ROB-100).
   */
  dialect(connectionId: string): Dialect;
  /** Cached introspection. */
  structure(ref: ObjectRef): Promise<TableStructure>;
  /** Endpoint for external tools (backup/restore): the tunnel's local port when SSH is used. */
  toolEndpoint(
    connectionId: string,
    database: string | null,
    origin: OriginPort,
  ): Promise<{
    /** Where the tool connects: the tunnel's local end when there is one. */
    host: string;
    /** Through a tunnel, the server's own name for TLS (verify-full); null or absent otherwise. */
    tlsHost?: string | null;
    port: number | null;
    socketPath: string | null;
    user: string | null;
    password: string | null;
    database: string | null;
    ssl: { mode: SslConfig['mode']; caFile: string | null; certFile: string | null; keyFile: string | null };
  }>;
}

/**
 * Told when a session's call reaches the front of its queue. `onDriver()` stays true until the call settles: a cancel
 * uses it to reach only its own call, as a server cancel stops whatever the driver runs.
 */
export type SlotStart = (onDriver: () => boolean) => void;

/** How a console entry shows a statement (ManagedSession.execute's `consoleEntry`). */
export interface ConsoleEntryText {
  sql: string;
  redact: (message: string) => string;
}

export interface ManagedSession {
  readonly connectionId: string;
  readonly key: InternalSessionKey;
  readonly database: string | null;
  /**
   * Runs one statement through the driver, records console.entry, maps errors to SuiteError. `consoleEntry` is how the
   * entry shows a statement whose text holds values (WP 5.13: the user's placeholders, and an error with secret-looking
   * values redacted); the driver still gets `sql`.
   */
  execute(
    sql: string,
    opts: ExecuteOptions & { origin: SafetyOrigin; onStart?: SlotStart; consoleEntry?: ConsoleEntryText },
  ): Promise<ExecuteResult>;
  /**
   * The dialect for SQL this session runs: built from its driver session's server facts as last read, after its
   * startup SQL, so literals are written as this session reads them (MySQL's NO_BACKSLASH_ESCAPES). Sessions of one
   * connection can differ: one opened after the startup SQL or the server's settings changed reads them its own way.
   */
  dialect(): Dialect;
  state(): SessionState;
}

export interface ResultWriter {
  readonly id: string;
  /** Resolves when accepted (backpressure). */
  append(rows: CellValue[][]): Promise<void>;
  complete(opts: { truncated: boolean }): void;
  fail(error: SuiteError): void;
}

/**
 * Where a result's rows came from: the connection, and the engine its session ran, which copied and exported SQL is
 * written for. Recorded when the result is created, so re-saving the connection with another engine, or deleting
 * it, doesn't change how the rows are written (ROB-112).
 */
export interface ResultSource {
  connectionId: string;
  engine: EngineId;
  /**
   * The saved connection's `updatedAt` as the open connection read it. A lookup for these rows (an INSERT's generated
   * columns) runs only while the connection is open with this version, never on one re-saved to another host since.
   */
  savedAt: string;
}

export interface ResultStore {
  create(meta: {
    columns: ColumnMeta[];
    runId: string | null;
    statementIndex: number | null;
    origin: OriginPort;
    /** Where the rows come from; a result without it can't be copied or exported as SQL (ROB-107). */
    source?: ResultSource;
  }): ResultWriter;
  info(resultId: string): ResultInfo;
  /** Where the result's rows came from, as recorded when it was created; null when unknown. */
  sourceOf(resultId: string): ResultSource | null;
  rows(resultId: string, offset: number, limit: number): CellValue[][];
  cell(resultId: string, row: number, column: number): CellValue;
  view(resultId: string, sort: SortSpec[], filterText: string | null): Promise<ResultInfo>;
  /** For export and copy. */
  iterate(resultId: string, batchSize: number): AsyncIterable<CellValue[][]>;
  /** Marks a result editable, or not editable with the reason results.info reports (WP 3.1). */
  setEditable(
    resultId: string,
    editable: EditableInfo | null,
    notEditableReason?: ResultInfo['notEditableReason'],
  ): void;
  close(resultIds: string[]): void;
}

/** What the safety gate judges: the statements, where they came from, and the session they would run on. */
export interface SafetyGateInput {
  connectionId: string;
  sessionKey: InternalSessionKey;
  statements: StatementSummary[];
  origin: SafetyOrigin;
  /**
   * The caller's own floor: `'confirm'` asks where the level and team floors would allow (WP 5.9: EXPLAIN ANALYZE on
   * a protected connection). It never changes a rejection or a confirmation already asked for.
   */
  atLeast?: 'confirm';
  /**
   * What the statements are confirmed for (default `run`). A token is bound to it, so confirming an EXPLAIN ANALYZE
   * that is rolled back never confirms running the statement for real (WP 5.9, review of #182).
   */
  purpose?: ConfirmationPurpose;
  /**
   * The parameter values the statements run with (WP 5.13, query.run's params): SHA-256 hex of their canonical text.
   * A token is bound to it, so a confirmation for one set of values never runs another.
   */
  paramsDigest?: string;
  /**
   * Origin `mcp` only (WP 5.18): the MCP bridge found that the connection lets agents write and isn't protected. Without
   * it every statement from `mcp` that isn't a read is refused.
   */
  mcpWrites?: boolean;
}

/** `usersApply` (WP 5.11, review of #232): a users.apply token redeems nothing else, and nothing else redeems it. */
export type ConfirmationPurpose = 'run' | 'explainAnalyze' | 'usersApply';

export interface SafetyGate {
  effectiveLevel(connectionId: string): { level: SafeModeLevel; source: 'connection' | 'environmentDefault' };
  /** Throws READ_ONLY_VIOLATION, CONFIRMATION_INVALID, or UNSUPPORTED for SQL that opens files by name. */
  check(
    input: SafetyGateInput & { confirmationToken?: string },
  ): Promise<{ allowed: true } | ConfirmationRequired>;
  /**
   * For previews: the confirmation (with token) when the level requires one, otherwise null. Throws
   * READ_ONLY_VIOLATION, or UNSUPPORTED for SQL that opens files by name.
   */
  confirmationFor(input: SafetyGateInput): ConfirmationRequired | null;
}

export interface JobManager {
  start(
    kind: JobKind,
    meta: { connectionId: string; title: string; origin: OriginPort },
    run: (job: JobHandle) => Promise<{ summary?: string; outputPath?: string }>,
  ): JobInfo;
  list(): JobInfo[];
  cancel(jobId: string): void;
}

export interface JobHandle {
  readonly jobId: string;
  readonly signal: AbortSignal;
  progress(p: { processed: number; total?: number | null; unit: JobInfo['unit']; message?: string }): void;
}

export interface EventBus {
  broadcast<E extends BroadcastEvent>(event: E, payload: EventPayload<E>): void;
  toOrigin<E extends RoutedEvent>(origin: OriginPort, event: E, payload: EventPayload<E>): void;
}

/** The error a stub throws until its owner implements it, e.g. `notImplemented('Opening connections', '1.6')`. */
export function notImplemented(what: string, wp: string): SuiteErrorException {
  return suiteError('UNSUPPORTED', `${what} is not implemented yet (WP ${wp})`);
}
