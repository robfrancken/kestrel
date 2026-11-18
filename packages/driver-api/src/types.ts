import type { Socket } from 'node:net';

import type {
  CellKind,
  CellValue,
  ColumnDef,
  ColumnMeta,
  CompletionSchema,
  ConnectionDraft,
  DataTypeSpec,
  DbPrincipal,
  DriverCapabilities,
  DriverInfo,
  EditValue,
  EngineId,
  ExplainPlan,
  FilterGroup,
  KillMode,
  ObjectKind,
  ObjectRef,
  PrincipalRef,
  PrivilegeGrant,
  QueryProgress,
  RowChange,
  SchemaInfo,
  SchemaNode,
  SecurityOperation,
  ServerLock,
  ServerProcess,
  ServerStatus,
  ServerVariable,
  SortSpec,
  SslConfig,
  StructureOperation,
  TableStructure,
} from '@suite/contracts';

// Spec 02 §7: the driver API. Every engine implements these interfaces; the core codes against them only.

/**
 * The `@suite/sql-tools` dialect ids (spec 02 §8). Re-declared here because driver-api may import only
 * contracts (spec 01 §3.1); a type test in `@suite/core` keeps the two identical.
 */
export type SqlDialect =
  | 'postgres'
  | 'mysql'
  | 'mariadb'
  | 'sqlite'
  | 'generic'
  | 'duckdb'
  | 'sqlserver'
  | 'cockroachdb'
  | 'redshift'
  | 'clickhouse';

/**
 * What one driver package offers (spec 02 §7.1). The optional members (WP 4.1, for WPs 5.9–5.11) each need their
 * feature in `capabilities.features`, which is how the UI knows they exist; the conformance `features` group checks
 * the two agree. They take the session to run on, so `drivers.list` can show features without connecting, and report
 * their catalog statements through `opts.onStatement` as the introspector does. Nothing here changes the server: a
 * kill is `Dialect.kill`, SQL the core gates. The plan of another session's statement is the core's too: it takes the
 * text from `processList`, splits it with sql-tools, refuses anything but one whole statement, and calls
 * `explainPlan` on it.
 */
export interface DriverDescriptor {
  info: DriverInfo;
  /** Pure, no I/O. */
  parseUrl(url: string): { draft: Partial<ConnectionDraft>; warnings: string[] };
  createDialect(server: ServerInfo | null): Dialect;
  connect(params: ConnectParams, signal: AbortSignal): Promise<DriverSession>;
  /** Cancel whatever `target` is executing. `connectAux` opens a short-lived extra session with the same params. */
  cancel(target: DriverSession, connectAux: () => Promise<DriverSession>): Promise<void>;
  capabilitiesFor(server: ServerInfo): DriverCapabilities;
  /**
   * Feature `explainPlan`: the normalised plan of one statement, with `highlights: []` (the core adds them). Without
   * `analyze` it never runs the statement. `analyze: true` (feature `explainAnalyze`) runs it; the core has already
   * gated it as a run.
   */
  explainPlan?(
    session: DriverSession,
    sql: string,
    opts: { analyze: boolean; signal: AbortSignal } & IntrospectOptions,
  ): Promise<ExplainPlan>;
  /**
   * Feature `processList`: the server's sessions. `own` marks `session` itself; the core marks its other sessions.
   * `query` is cut to PROCESS_QUERY_MAX_BYTES in UTF-8, with `queryTruncated` set; the core caps the list.
   */
  processList?(session: DriverSession, opts?: IntrospectOptions): Promise<ServerProcess[]>;
  /** Feature `locks`. */
  locks?(session: DriverSession, opts?: IntrospectOptions): Promise<ServerLock[]>;
  /** Feature `serverStatus`. */
  serverStatus?(session: DriverSession, opts?: IntrospectOptions): Promise<ServerStatus>;
  /** Feature `serverVariables`: settings (`variables`) or status counters (`status`). */
  serverVariables?(
    session: DriverSession,
    kind: 'variables' | 'status',
    opts?: IntrospectOptions,
  ): Promise<ServerVariable[]>;
  /** Feature `principals`: roles and users. */
  principals?(session: DriverSession, opts?: IntrospectOptions): Promise<DbPrincipal[]>;
  /**
   * Feature `principals` (WP 5.11, K2): the account the session signs in as (Postgres `session_user`, MySQL and
   * MariaDB `CURRENT_USER()`), which `principals` lists, and the privilege the account lacks to list every account, as
   * the engine names it (`SELECT on mysql.user`), or null. The core marks that account `current` and keeps changes from
   * locking it out.
   */
  currentAccount?(
    session: DriverSession,
    opts?: IntrospectOptions,
  ): Promise<{ principal: PrincipalRef; limitedBy: string | null }>;
  /**
   * Feature `privileges`: the grants of one principal (by name and, on MySQL and MariaDB, host), on one object, or all.
   * A `database` or `schema` object scopes them to that container: the grants on it and on everything in it (on MySQL
   * and MariaDB a database also brings the global and wildcard-pattern grants that apply there). A driver whose
   * sessions are bound to one database (Postgres) answers for the session's database, and for every database's own
   * database-level grants.
   */
  privileges?(
    session: DriverSession,
    scope: { principal?: PrincipalRef; object?: ObjectRef },
    opts?: IntrospectOptions,
  ): Promise<PrivilegeGrant[]>;
}

/** `flavor` is e.g. 'mariadb'. */
export interface ServerInfo {
  version: string;
  versionNumber: number | null;
  flavor: string | null;
  /**
   * The managed service the server runs on, when the driver can tell (WP 5.10, K2). `rds` covers Amazon RDS and
   * Aurora, where `Dialect.kill` calls the service's own procedures. Absent or null otherwise.
   */
  managed?: 'rds' | null;
}

/** Spec 02 §7.2. The core resolves secrets, tunnels and files before it calls `connect`. */
export interface ConnectParams {
  /** Already rewritten to 127.0.0.1 and the local tunnel port when SSH is used. */
  host: string | null;
  port: number | null;
  socketPath: string | null;
  user: string | null;
  password: string | null;
  /**
   * WP 5.19 (2.45.0): `password` is a short-lived token from this cloud sign-in, not a stored password. A MySQL driver
   * may answer `mysql_clear_password` with it only over TLS; a SQL Server driver signs in with an `azureEntra` token as
   * an Entra access token. Absent: an ordinary password.
   */
  cloudToken?: 'awsRdsIam' | 'azureEntra';
  database: string | null;
  file: string | null;
  /** File contents, loaded by the core. */
  ssl: {
    mode: SslConfig['mode'];
    ca: string | null;
    cert: string | null;
    key: string | null;
    servername: string | null;
  };
  options: Record<string, string>;
  /** Open a read-only session where the engine supports it (spec 01 §4.5). */
  readOnly: boolean;
  /** The product name, `brand.name` from \/brand. */
  applicationName: string;
  connectTimeoutMs: number;
  statementTimeoutMs: number | null;
  /**
   * The core's egress gate (suite principles §3.2): a new, unconnected socket whose `connect()` the gate checks and
   * records. A driver that opens TCP connections must use it for every one when it's set, including cancel
   * requests and auxiliary sessions; TLS upgrades run over the same socket. Unset (external tools, older cores),
   * the driver opens its own sockets. Unix-socket connections (`socketPath`) don't use it.
   */
  socketFactory?: () => Socket;
  /**
   * The core's egress gate for HTTP (suite principles §3.2, WP 5.7): https, or plain http to a loopback host; every
   * redirect hop checked; credential headers dropped on a change of origin; errors never carry the URL. A driver that
   * speaks HTTP sends every request through it, cancels and auxiliary sessions included, and refuses to connect when
   * it isn't set: it never falls back to the global `fetch`.
   */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

/** Spec 02 §7.3. */
export interface ExecuteOptions {
  signal: AbortSignal;
  /** Rows per `onRows` call; the core adapts it. */
  batchSize: number;
  /** Called once, before any rows, for row-returning statements. */
  onColumns(columns: ColumnMeta[]): void;
  /** Must be awaited: backpressure. */
  onRows(rows: CellValue[][]): Promise<void>;
  onNotice?(message: string): void;
  /**
   * Values bound to the statement's placeholders, in order (WP 4.1, for WP 5.13). The SQL already uses the dialect's
   * own `parameterStyle`: the core rewrites `:name`, `$n` and `?` keys to positions first. Absent or empty when the
   * statement has no placeholders; a count that doesn't match them rejects with INVALID_INPUT or the server's error.
   */
  params?: readonly CellValue[];
  /**
   * The server's progress while the statement runs (WP 5.5, 2.46.0), from a driver whose server reports it
   * (ClickHouse): at most 4 calls a second, and once at the end. The core sends it on as `query.statementProgress`.
   */
  onProgress?(progress: QueryProgress): void;
}

export interface ExecuteResult {
  returnedRows: boolean;
  rowsAffected: number | null;
  /** e.g. 'INSERT', 'CREATE TABLE'. */
  command: string | null;
  /** MySQL/MariaDB/SQLite; used to re-select inserted rows without RETURNING. */
  lastInsertId: string | null;
}

/**
 * One live database connection (spec 02 §7.3). Value rules for every driver: every value is a `CellValue`; no
 * library parsing that loses information or shifts time zones; integers inside ±(2^53 − 1) may be plain numbers;
 * binary becomes `binary`, with the full bytes kept by the result store.
 */
export interface DriverSession {
  readonly server: ServerInfo;
  /** Postgres pid, MySQL thread id; used by cancel. */
  readonly backendId: string | null;
  readonly introspector: Introspector;
  /** Executes exactly one statement. Rejects with SuiteError. */
  execute(sql: string, opts: ExecuteOptions): Promise<ExecuteResult>;
  transactionState(): 'idle' | 'active' | 'failed' | 'unknown';
  currentDatabase(): Promise<string | null>;
  currentSchema(): Promise<string | null>;
  /** When `capabilities.databaseSwitchInSession`. */
  useDatabase?(name: string): Promise<void>;
  /** Postgres: search_path. */
  setSchema?(name: string): Promise<void>;
  isAlive(): boolean;
  close(): Promise<void>;
}

/**
 * One catalog statement an introspector sent (SQL-12), reported through `IntrospectOptions.onStatement` so the core
 * can show it in the console log. Never carries parameter values: `sql` keeps its placeholders.
 */
export interface IntrospectionStatement {
  /** The text as sent, with placeholders (`$1`, `?`) in place of parameter values. */
  sql: string;
  /** ISO 8601, when the statement was sent. */
  startedAt: string;
  durationMs: number;
  status: 'ok' | 'error' | 'cancelled';
  /** Rows the statement returned; null when it failed or the count is unknown. */
  rowCount: number | null;
  /** The error message when the statement failed. */
  error: string | null;
}

/** Per-call options every `Introspector` method accepts last. Optional: drivers that ignore them still conform. */
export interface IntrospectOptions {
  /**
   * Called once for every statement the call sends, after it finishes and before the call settles. Must be cheap
   * (no per-row work); `reportStatement` calls it for you and ignores a throwing observer.
   */
  onStatement?(statement: IntrospectionStatement): void;
}

/**
 * Spec 02 §7.4. Uses the engine's catalogs efficiently and handles 10,000+ tables within the spec 04 §6 budget. Every
 * method takes an optional `IntrospectOptions` last; a driver that reports its SQL passes each catalog statement to
 * `opts.onStatement`.
 */
export interface Introspector {
  databases(opts?: IntrospectOptions): Promise<string[]>;
  schemas(database: string | null, opts?: IntrospectOptions): Promise<SchemaInfo[]>;
  objects(
    scope: { database: string | null; schema: string | null },
    kinds?: ObjectKind[],
    opts?: IntrospectOptions,
  ): Promise<SchemaNode[]>;
  /** Tables, views, materialized views. */
  table(ref: ObjectRef, opts?: IntrospectOptions): Promise<TableStructure>;
  /**
   * Optional (WP 5.12, for schema diff and other whole-schema readers): every table, view and materialized view in
   * one scope, each as `table(ref)` returns it for the ref `objects()` lists, in any order. It sends a fixed number
   * of catalog statements however many tables the scope holds, never a set per table. Without it the core calls
   * `objects()`, then `table()` for each one. The `bulkTables` conformance group checks it.
   */
  tables?(
    scope: { database: string | null; schema: string | null },
    opts?: IntrospectOptions,
  ): Promise<TableStructure[]>;
  ddl(ref: ObjectRef, opts?: IntrospectOptions): Promise<string>;
  completion(
    scope: { database: string | null; schema: string | null },
    opts?: IntrospectOptions,
  ): Promise<CompletionSchema>;
  /** User-defined types (enums, domains…). */
  types(database: string | null, opts?: IntrospectOptions): Promise<DataTypeSpec[]>;
  estimateCount(ref: ObjectRef, opts?: IntrospectOptions): Promise<number | null>;
}

/** A value, or a promise of it: what a builder an external driver answers remotely returns (WP 5.1). */
export type MaybePromise<T> = T | Promise<T>;

/** What `Dialect.structure` builds for one operation. */
export interface StructureStatements {
  statements: string[];
  warnings: string[];
  transactional: boolean;
}

/**
 * The SQL an engine generates (spec 02 §7.5). Output is deterministic: the same input gives byte-identical SQL.
 * Literals are escaped for the session's actual settings, LIKE-based filters escape `%`, `_` and the escape
 * character, and every identifier is quoted.
 *
 * `select`, `count`, `rowChanges` and `structure` may return a promise (WP 5.1, 2.44.0): an external driver builds
 * them in its own process. Every built-in dialect answers synchronously; callers always await them.
 */
export interface Dialect {
  engine: EngineId;
  sqlToolsDialect: SqlDialect;
  /** sql-formatter language id. */
  formatterLanguage: string;
  quoteIdentifier(name: string): string;
  /** Quoted, schema-qualified where applicable. */
  qualify(ref: ObjectRef): string;
  /** Escaped literal; `{ $default: true }` → DEFAULT. */
  literal(value: EditValue, column?: ColumnDef): string;
  select(q: {
    ref: ObjectRef;
    columns: string[] | null;
    filters: FilterGroup | null;
    sort: SortSpec[];
    limit: number;
    offset: number;
  }): MaybePromise<string>;
  count(q: { ref: ObjectRef; filters: FilterGroup | null }): MaybePromise<string>;
  rowChanges(input: {
    ref: ObjectRef;
    structure: TableStructure;
    keyColumns: string[];
    changes: RowChange[];
    returning: boolean;
  }): MaybePromise<string[]>;
  structure(op: StructureOperation, current: TableStructure | null): MaybePromise<StructureStatements>;
  /** Plan-only: never ANALYZE (query lens §4.4). */
  explain(sql: string): string;
  /** Built-in types for the type picker. */
  typeCatalog(): DataTypeSpec[];
  /**
   * Feature `securityDdl` (WP 4.1, for WP 5.11): the statements one security operation runs. Names, and each part of
   * a grant pattern but `*`, go through `quoteIdentifier()`; passwords and values through `literal()`. The only text
   * written unquoted is what the contract's patterns allow: privilege keywords (PRIVILEGE_PATTERN), configuration
   * parameters (CONFIG_PARAMETER_PATTERN, dotted parts quoted one by one where the engine allows it) and the `*` of a
   * grant pattern (GRANT_OBJECT_PATTERN). `display` is the statement with every password masked, for previews,
   * confirmations, history and the console log.
   *
   * WP 5.11: `display` writes a password, a verifier or a hash as PASSWORD_MASK, which isn't SQL. Only the privileges
   * `capabilities.security` lists for the grant's level are written. `{ name: 'public' }` is PUBLIC (Postgres); a
   * schema grant with the pattern `*` is every object in the schema (`ALL SEQUENCES IN SCHEMA` for USAGE, `ALL TABLES
   * IN SCHEMA` otherwise); a revoke of a grant with `grantable: true` revokes only its grant option. A dialect may
   * write one statement for several grants that share principal, target and grant option.
   */
  security?(op: SecurityOperation): { statements: { sql: string; display: string }[]; warnings: string[] };
  /**
   * Feature `killProcess` (WP 4.1, for WP 5.10): the statement that cancels a session's running query (`query`) or
   * ends the session (`connection`), with the process id through `literal()`, never raw. The core gates that exact
   * statement under the `admin` safety origin and runs it on a short-lived extra session. A user without the
   * privilege gets QUERY_ERROR with `data: { reason: 'missingPrivilege', privilege }`, the privilege as the engine
   * names it.
   *
   * `backendStartedAt` (WP 5.10, review of #198) is the target's `ServerProcess.backendStartedAt` as the core listed
   * it, when it had one. A dialect that can bind it does, through `literal()`: the statement then acts only on the
   * session with that id that started then, so it never ends another session that took a reused id. Either way the
   * statement answers one row whose first cell is `false` when no session matched (the core reports `processGone`);
   * a dialect that can't bind it (MySQL's KILL) ignores it.
   */
  kill?(target: { processId: string; mode: KillMode; backendStartedAt?: string | null }): string;
  /**
   * The placeholders the driver binds (WP 4.1, for WP 5.13): `$1, $2, …` or `?`. Absent means the driver binds
   * nothing, and the core inlines each value with `literal()` instead (`query.statementFinished.paramsInlined`).
   */
  parameterStyle?: 'dollarNumber' | 'questionMark';
}

/**
 * Where a conformance run points (spec 02 §1, "TestEnv"). The driver's conformance test file builds it, usually from
 * `@suite/test-env`; the suite only passes it to the fixture.
 */
export interface TestEnv {
  /** Shown in test names, e.g. 'pg18' or 'sqlite'. */
  label: string;
  host: string | null;
  port: number | null;
  user: string | null;
  password: string | null;
  /** A scratch folder for files the run creates (SQLite databases); null for server engines. */
  tempDir: string | null;
}

/**
 * What each driver package's `test/conformance.fixture.ts` supplies (spec 02 §7.6). `setupSql` creates the standard
 * fixture objects: `suite_customers`, `suite_orders`, `suite_types`, `suite_nokey`, `suite_big`, `suite_view`, and, where the engine has
 * them, `suite_matview`, `suite_fn`, `suite_proc`, `suite_trg`, `suite_seq`, `suite_mood`, `suite_other.suite_customers` and
 * `Weird "Name" Tbl`.
 *
 * Shapes the suite relies on: `suite_customers` has an integer primary key and a unique `email` column of a text type;
 * `suite_orders` has a `customer_id` foreign key to it, ON DELETE CASCADE (with no delete action where the engine has
 * no cascading foreign keys, which declares `introspection.foreignKeyCascade`), a composite index and a check;
 * `suite_types` has an integer primary key `id` that increases with each insert; `suite_big` has `bigTableRows` rows.
 */
export interface ConformanceFixture {
  engine: EngineId;
  descriptor: DriverDescriptor;
  /** A server-level connection for setup. */
  adminParams(env: TestEnv): ConnectParams;
  /** A connection to the per-run test database. */
  paramsFor(env: TestEnv, database: string): ConnectParams;
  createDatabase(admin: DriverSession, name: string): Promise<void>;
  dropDatabase(admin: DriverSession, name: string): Promise<void>;
  /** Creates the standard fixture objects. */
  setupSql: string[];
  /** For cancel tests. */
  sleepSql(seconds: number): string;
  /**
   * Each `insertSql` inserts one row into `suite_types` holding the sample in `column`. The suite reads it back from the
   * row with the highest `id` and expects exactly `expected`, with a column of kind `kind`.
   */
  typeSamples: { column: string; insertSql: string; expected: CellValue; kind: CellKind }[];
  /** ≥ 100,000. */
  bigTableRows: number;
}
