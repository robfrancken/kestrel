import {
  suiteError,
  type CellValue,
  type ColumnDefinition,
  type ColumnMeta,
  type DriverCapabilities,
  type FkAction,
  type ForeignKeyDefinition,
  type ObjectKind,
  type ObjectRef,
  type RowChange,
  type TableDefinition,
} from '@suite/contracts';

import type {
  ConformanceFixture,
  ConnectParams,
  Dialect,
  DriverSession,
  ExecuteResult,
  TestEnv,
} from '../types';

/** Every group of spec 02 §7.6 and WP 4.1, in the order the suite runs them. */
export const CONFORMANCE_GROUPS = [
  'connect',
  'errors',
  'streaming',
  'cancel',
  'typeSamples',
  'literals',
  'nullVsEmpty',
  'introspection',
  'bulkTables',
  'introspectionStatements',
  'ddlRoundTrip',
  'filters',
  'count',
  'rowChanges',
  'structure',
  'transactions',
  'readOnly',
  'notices',
  'timestamps',
  'features',
  'explainPlan',
  'activity',
  'principals',
  'bindParameters',
  'socketFactory',
  'fetch',
] as const;

export type ConformanceGroup = (typeof CONFORMANCE_GROUPS)[number];

/**
 * The single tests inside a group that an engine may declare it can't run (WP 5.4), as `<group>.<case>`. A declared
 * `introspection.foreignKeyCascade` (an engine without cascading foreign keys, whose fixture creates suite_orders' key
 * with no delete action) checks that the key reports `noAction` or `restrict` instead of `cascade`. A declared
 * `errors.unknownDatabase` (WP 5.6) is an engine that accepts any database name at connect and errors only when a name
 * resolves (CockroachDB). For an engine that can't add a plain index, or has no foreign keys or unique constraints (WP
 * 5.5, ClickHouse), a declared `structure.addIndex` checks that the dialect refuses an added plain index with
 * UNSUPPORTED, a declared `introspection.foreignKeys` that suite_orders reports no foreign key (and its fixture creates
 * none), and a declared `introspection.uniques` that suite_customers reports no unique constraint (and its fixture
 * creates none). The bulkTables group's extra tables then have no index or foreign key either.
 */
export const CONFORMANCE_CASES = [
  'structure.addForeignKey',
  'introspection.foreignKeyCascade',
  'errors.unknownDatabase',
  'structure.addIndex',
  'introspection.foreignKeys',
  'introspection.uniques',
] as const;

export type ConformanceCase = (typeof CONFORMANCE_CASES)[number];

export interface ConformanceOptions {
  env: TestEnv;
  /** The per-run database, e.g. `testDatabaseName('conformance')` from `@suite/test-env` (spec 04 §2.4). */
  databaseName: string;
  /** Splits a script into statements: pass `@suite/sql-tools`' `splitStatements` for the engine's dialect. */
  splitStatements(sql: string): string[];
  /** Groups the engine can't run, each with the reason shown in the skipped test's name. */
  skip?: Partial<Record<ConformanceGroup, string>>;
  /** Single cases the engine can't run, each with its reason; the rest of their group still runs (WP 5.4). */
  skipCases?: Partial<Record<ConformanceCase, string>>;
  /** A statement that raises exactly one notice, and its text. Without it the notices group is skipped. */
  notice?: { sql: string; message: string };
  /** A statement that sets the session time zone. Without it the time-zone test is skipped. */
  setTimeZoneSql?(zone: string): string;
  /**
   * The driver reports its catalog statements through `IntrospectOptions.onStatement` (SQL-12). Without it the
   * introspectionStatements group is skipped.
   */
  introspectionStatements?: boolean;
  /**
   * The introspector has `tables()` (WP 5.12). The bulkTables group runs whenever it has, and with this option a
   * missing `tables()` fails it instead of skipping it as not supported.
   */
  bulkTables?: boolean;
  /**
   * The driver opens its TCP connections through `ConnectParams.socketFactory` (suite principles §3.2). Without it
   * the socketFactory group is skipped.
   */
  socketFactory?: boolean;
  /**
   * The driver sends its HTTP requests through `ConnectParams.fetch` (suite principles §3.2, WP 5.7). The fixture's
   * `paramsFor` sets `fetch` to the transport the group wraps. Without it the fetch group is skipped.
   */
  fetch?: boolean;
  /** Per-test timeout; default 30 s. Setup gets four times as long. */
  timeoutMs?: number;
}

export interface Executed {
  columns: ColumnMeta[];
  rows: CellValue[][];
  notices: string[];
  result: ExecuteResult;
  /** How many times `onColumns` was called. */
  columnCalls: number;
}

/** Runs one statement, with `params` bound to its placeholders, and collects everything it streams. */
export async function run(
  session: DriverSession,
  sql: string,
  batchSize = 1000,
  params?: readonly CellValue[],
): Promise<Executed> {
  const out: Omit<Executed, 'result'> = { columns: [], rows: [], notices: [], columnCalls: 0 };
  const result = await session.execute(sql, {
    signal: new AbortController().signal,
    batchSize,
    ...(params === undefined ? {} : { params }),
    onColumns(columns) {
      out.columns = columns;
      out.columnCalls++;
    },
    onRows(rows) {
      for (const row of rows) out.rows.push(row);
      return Promise.resolve();
    },
    onNotice: (message) => out.notices.push(message),
  });
  return { ...out, result };
}

/** A number from an integer-ish cell: 42, { $t: 'bigint', v: '42' }, '42'. */
export function toNumber(value: CellValue | undefined): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value);
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value && (value.$t === 'bigint' || value.$t === 'decimal')) return Number(value.v);
  return Number.NaN;
}

export const column = (name: string, dataType: string, nullable = true): ColumnDefinition => ({
  name,
  dataType,
  nullable,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
});

/** State shared by every group: the admin and main sessions, the dialect, and lazily created probe tables. */
export class SuiteContext {
  admin: DriverSession | null = null;
  session!: DriverSession;
  dialect!: Dialect;
  capabilities!: DriverCapabilities;
  defaultSchema: string | null = null;
  private readonly opened: DriverSession[] = [];
  private readonly probes = new Map<string, Promise<ObjectRef>>();

  constructor(
    readonly fixture: ConformanceFixture,
    readonly options: ConformanceOptions,
  ) {}

  get databaseName(): string {
    return this.options.databaseName;
  }

  params(overrides: Partial<ConnectParams> = {}, database = this.databaseName): ConnectParams {
    return { ...this.fixture.paramsFor(this.options.env, database), ...overrides };
  }

  /** Opens a session that tear-down closes. */
  async connect(
    overrides: Partial<ConnectParams> = {},
    database = this.databaseName,
  ): Promise<DriverSession> {
    const session = await this.fixture.descriptor.connect(
      this.params(overrides, database),
      new AbortController().signal,
    );
    this.opened.push(session);
    return session;
  }

  async setUp(): Promise<void> {
    const { descriptor } = this.fixture;
    this.admin = await descriptor.connect(
      this.fixture.adminParams(this.options.env),
      new AbortController().signal,
    );
    await this.fixture.createDatabase(this.admin, this.databaseName);
    this.session = await this.connect();
    for (const sql of this.fixture.setupSql) await run(this.session, sql);
    this.dialect = descriptor.createDialect(this.session.server);
    this.capabilities = descriptor.capabilitiesFor(this.session.server);
    this.defaultSchema = this.capabilities.schemas ? await this.session.currentSchema() : null;
  }

  async tearDown(): Promise<void> {
    for (const session of this.opened.splice(0)) {
      if (session.isAlive()) await session.close().catch(() => undefined);
    }
    if (this.admin) {
      await this.fixture.dropDatabase(this.admin, this.databaseName).catch(() => undefined);
      await this.admin.close().catch(() => undefined);
    }
  }

  /** A ref in the test database, the way the core passes them to drivers (connectionId ''). */
  ref(name: string, kind: ObjectKind = 'table', database = this.databaseName): ObjectRef {
    return {
      connectionId: '',
      database: this.capabilities.multipleDatabases ? database : null,
      schema: this.defaultSchema,
      name,
      kind,
    };
  }

  /** The test database's default scope, as `objects()`, `completion()` and `tables()` take it. */
  scope(): { database: string | null; schema: string | null } {
    return { database: this.ref('x').database, schema: this.defaultSchema };
  }

  /**
   * A `customer_id` column typed like suite_customers' primary key, and a foreign key from it to that key named
   * `<table>_customer_fkey`, for probe tables that reference suite_customers.
   */
  async customerReference(
    table: string,
    onDelete: FkAction,
  ): Promise<{ column: ColumnDefinition; foreignKey: ForeignKeyDefinition }> {
    const customers = await this.session.introspector.table(this.ref('suite_customers'));
    const key = customers.columns.find((c) => c.isPrimaryKey);
    if (!key) throw suiteError('INTERNAL', 'suite_customers has no primary key column');
    return {
      column: column('customer_id', key.dataType),
      foreignKey: {
        name: `${table}_customer_fkey`,
        columns: ['customer_id'],
        referencedSchema: this.defaultSchema,
        referencedTable: 'suite_customers',
        referencedColumns: [key.name],
        onUpdate: 'noAction',
        onDelete,
      },
    };
  }

  /** Runs every statement of a script on `session`. */
  async script(session: DriverSession, sql: string): Promise<void> {
    for (const statement of this.options.splitStatements(sql)) await run(session, statement);
  }

  /**
   * Creates a table through the dialect, once per name. Its first column is the primary key; `keys` adds indexes and
   * foreign keys.
   */
  table(
    name: string,
    columns: ColumnDefinition[],
    rows: Record<string, CellValue>[],
    keys: Partial<Pick<TableDefinition, 'indexes' | 'foreignKeys'>> = {},
  ): Promise<ObjectRef> {
    let probe = this.probes.get(name);
    if (!probe) {
      probe = this.createTable(name, columns, rows, keys);
      this.probes.set(name, probe);
    }
    return probe;
  }

  /** Drops a table through the dialect; `table()` creates it again if asked. */
  async dropTable(ref: ObjectRef): Promise<void> {
    this.probes.delete(ref.name);
    const { statements } = await this.dialect.structure({ kind: 'dropObject', ref, cascade: false }, null);
    for (const sql of statements) await run(this.session, sql);
  }

  private async createTable(
    name: string,
    columns: ColumnDefinition[],
    rows: Record<string, CellValue>[],
    keys: Partial<Pick<TableDefinition, 'indexes' | 'foreignKeys'>>,
  ): Promise<ObjectRef> {
    const ref = this.ref(name);
    const { statements } = await this.dialect.structure(
      {
        kind: 'createTable',
        table: {
          database: ref.database,
          schema: ref.schema,
          name,
          columns,
          primaryKey: [columns[0]?.name ?? 'id'],
          indexes: keys.indexes ?? [],
          foreignKeys: keys.foreignKeys ?? [],
          checks: [],
          uniques: [],
          comment: null,
          options: {},
        },
      },
      null,
    );
    for (const sql of statements) await run(this.session, sql);
    if (rows.length > 0)
      await this.change(
        ref,
        rows.map((values) => ({ op: 'insert', values })),
      );
    return ref;
  }

  /** Applies row changes through the dialect; returns each statement's result. */
  async change(ref: ObjectRef, changes: RowChange[], returning = false): Promise<Executed[]> {
    const structure = await this.session.introspector.table(ref);
    const statements = await this.dialect.rowChanges({
      ref,
      structure,
      keyColumns: structure.primaryKey ?? [],
      changes,
      returning,
    });
    const results: Executed[] = [];
    for (const sql of statements) results.push(await run(this.session, sql));
    return results;
  }

  /** The values of `column` in a table, ordered by `orderBy`. */
  async values(
    ref: ObjectRef,
    column: string,
    orderBy: string,
    session = this.session,
  ): Promise<CellValue[]> {
    const sql = await this.dialect.select({
      ref,
      columns: [column],
      filters: null,
      sort: [{ column: orderBy, direction: 'asc' }],
      limit: 100_000,
      offset: 0,
    });
    return (await run(session, sql)).rows.map((row) => row[0] ?? null);
  }
}
