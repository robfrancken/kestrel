import type {
  CellKind,
  CellValue,
  ColumnDef,
  ColumnMeta,
  CompletionSchema,
  ConnectionDraft,
  DataTypeSpec,
  DriverCapabilities,
  DriverInfo,
  EditValue,
  EngineId,
  FilterGroup,
  ObjectKind,
  ObjectRef,
  RowChange,
  SchemaInfo,
  SchemaNode,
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
export type SqlDialect = 'postgres' | 'mysql' | 'mariadb' | 'sqlite' | 'generic';

/** What one driver package offers (spec 02 §7.1). */
export interface DriverDescriptor {
  info: DriverInfo;
  /** Pure, no I/O. */
  parseUrl(url: string): { draft: Partial<ConnectionDraft>; warnings: string[] };
  createDialect(server: ServerInfo | null): Dialect;
  connect(params: ConnectParams, signal: AbortSignal): Promise<DriverSession>;
  /** Cancel whatever `target` is executing. `connectAux` opens a short-lived extra session with the same params. */
  cancel(target: DriverSession, connectAux: () => Promise<DriverSession>): Promise<void>;
  capabilitiesFor(server: ServerInfo): DriverCapabilities;
}

/** `flavor` is e.g. 'mariadb'. */
export interface ServerInfo {
  version: string;
  versionNumber: number | null;
  flavor: string | null;
}

/** Spec 02 §7.2. The core resolves secrets, tunnels and files before it calls `connect`. */
export interface ConnectParams {
  /** Already rewritten to 127.0.0.1 and the local tunnel port when SSH is used. */
  host: string | null;
  port: number | null;
  socketPath: string | null;
  user: string | null;
  password: string | null;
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
  /** Executes exactly one statement. Rejects with FtError. */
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

/** Spec 02 §7.4. Uses the engine's catalogs efficiently and handles 10,000+ tables within the spec 04 §6 budget. */
export interface Introspector {
  databases(): Promise<string[]>;
  schemas(database: string | null): Promise<SchemaInfo[]>;
  objects(
    scope: { database: string | null; schema: string | null },
    kinds?: ObjectKind[],
  ): Promise<SchemaNode[]>;
  /** Tables, views, materialized views. */
  table(ref: ObjectRef): Promise<TableStructure>;
  ddl(ref: ObjectRef): Promise<string>;
  completion(scope: { database: string | null; schema: string | null }): Promise<CompletionSchema>;
  /** User-defined types (enums, domains…). */
  types(database: string | null): Promise<DataTypeSpec[]>;
  estimateCount(ref: ObjectRef): Promise<number | null>;
}

/**
 * The SQL an engine generates (spec 02 §7.5). Output is deterministic: the same input gives byte-identical SQL.
 * Literals are escaped for the session's actual settings, LIKE-based filters escape `%`, `_` and the escape
 * character, and every identifier is quoted.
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
  }): string;
  count(q: { ref: ObjectRef; filters: FilterGroup | null }): string;
  rowChanges(input: {
    ref: ObjectRef;
    structure: TableStructure;
    keyColumns: string[];
    changes: RowChange[];
    returning: boolean;
  }): string[];
  structure(
    op: StructureOperation,
    current: TableStructure | null,
  ): { statements: string[]; warnings: string[]; transactional: boolean };
  explain(sql: string): string;
  /** Built-in types for the type picker. */
  typeCatalog(): DataTypeSpec[];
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
 * fixture objects: `ft_customers`, `ft_orders`, `ft_types`, `ft_nokey`, `ft_big`, `ft_view`, and, where the engine has
 * them, `ft_matview`, `ft_fn`, `ft_proc`, `ft_trg`, `ft_seq`, `ft_mood`, `ft_other.ft_customers` and
 * `Weird "Name" Tbl`.
 *
 * Shapes the suite relies on: `ft_customers` has an integer primary key and a unique `email` column of a text type;
 * `ft_types` has an integer primary key `id` that increases with each insert; `ft_big` has `bigTableRows` rows.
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
   * Each `insertSql` inserts one row into `ft_types` holding the sample in `column`. The suite reads it back from the
   * row with the highest `id` and expects exactly `expected`, with a column of kind `kind`.
   */
  typeSamples: { column: string; insertSql: string; expected: CellValue; kind: CellKind }[];
  /** ≥ 100,000. */
  bigTableRows: number;
}
