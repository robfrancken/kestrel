import type {
  CellKind,
  CellValue,
  ColumnDefinition,
  EditValue,
  FkAction,
  ObjectRef,
  RowChange,
  TableDefinition,
  TableStructure,
} from '@suite/contracts';

import type { ConformanceFixture, ConnectParams } from '../types';
import { createFakeDialect } from './dialect';
import type { FakeDriver } from './driver';
import { fakeSql } from './ops';

// The conformance fixture for FakeDriver (spec 02 §7.6). Real drivers write theirs in their engine's SQL; the fake
// builds its fixture SQL with its own dialect. In src since WP 5.1, so the core can run the suite through the external
// driver adapter with the same fixture.

const col = (name: string, dataType: string, extra: Partial<ColumnDefinition> = {}): ColumnDefinition => ({
  name,
  dataType,
  nullable: true,
  default: { kind: 'none' },
  autoIncrement: false,
  comment: null,
  collation: null,
  ...extra,
});

const table = (
  name: string,
  columns: ColumnDefinition[],
  extra: Partial<TableDefinition> = {},
): TableDefinition => ({
  database: null,
  schema: 'public',
  name,
  columns,
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [],
  checks: [],
  uniques: [],
  comment: null,
  options: {},
  ...extra,
});

const id = col('id', 'integer', { nullable: false, autoIncrement: true });

const CUSTOMER_TABLE = table(
  'suite_customers',
  [id, col('email', 'varchar(255)', { nullable: false }), col('name', 'text')],
  {
    uniques: [{ name: null, columns: ['email'] }],
    comment: 'Customers of the shop',
  },
);

/** suite_orders; its key to suite_customers is ON DELETE CASCADE unless an engine without cascading keys says not. */
const orders = (onDelete: FkAction): TableDefinition =>
  table(
    'suite_orders',
    [
      id,
      col('customer_id', 'integer', { nullable: false }),
      col('status', 'varchar(20)'),
      col('total', 'numeric(10,2)'),
    ],
    {
      indexes: [{ name: null, columns: [{ name: 'customer_id' }, { name: 'status' }], unique: false }],
      foreignKeys: [
        {
          name: null,
          columns: ['customer_id'],
          referencedSchema: 'public',
          referencedTable: 'suite_customers',
          referencedColumns: ['id'],
          onUpdate: 'noAction',
          onDelete,
        },
      ],
      checks: [{ name: null, expression: 'total >= 0' }],
    },
  );

const TYPES = table('suite_types', [
  id,
  col('c_int', 'integer'),
  col('c_bigint', 'bigint'),
  col('c_text', 'text'),
  col('c_bool', 'boolean'),
  col('c_decimal', 'numeric(40,0)'),
  col('c_date', 'date'),
  col('c_ts', 'timestamp'),
  col('c_tstz', 'timestamptz'),
  col('c_json', 'json'),
]);

const NOKEY = table('suite_nokey', [col('a', 'integer'), col('b', 'text')], { primaryKey: null });

const ref = (name: string): ObjectRef => ({
  connectionId: '',
  database: null,
  schema: 'public',
  name,
  kind: 'table',
});

/** The structure the dialect needs for `rowChanges`; only column names and ordinals matter to the fake. */
const structureOf = (def: TableDefinition): TableStructure =>
  ({
    ref: ref(def.name),
    columns: def.columns.map((c, i) => ({ name: c.name, ordinal: i + 1 })),
  }) as TableStructure;

/**
 * The conformance fixture for `fake`, which connects with its server's password. `ordersOnDelete` gives suite_orders'
 * key another delete action, for an engine without cascading keys. `foreignKeys: false` and `uniques: false` leave
 * out suite_orders' key and suite_customers' unique email, for an engine that has neither (WP 5.5, ClickHouse).
 * Create the fake with `speaksHttp: true` for the fetch group.
 */
export function fakeConformanceFixture(
  fake: FakeDriver,
  options: { ordersOnDelete?: FkAction; foreignKeys?: false; uniques?: false } = {},
): ConformanceFixture {
  const withKey = orders(options.ordersOnDelete ?? 'cascade');
  const ORDERS = options.foreignKeys === false ? { ...withKey, foreignKeys: [] } : withKey;
  const CUSTOMERS = options.uniques === false ? { ...CUSTOMER_TABLE, uniques: [] } : CUSTOMER_TABLE;
  const dialect = createFakeDialect(fake.descriptor.info.engine);
  const create = (def: TableDefinition): string[] =>
    dialect.structure({ kind: 'createTable', table: def }, null).statements;
  const insert = (def: TableDefinition, rows: Record<string, EditValue>[]): string[] =>
    dialect.rowChanges({
      ref: ref(def.name),
      structure: structureOf(def),
      keyColumns: def.primaryKey ?? [],
      changes: rows.map((values): RowChange => ({ op: 'insert', values })),
      returning: false,
    });
  const sample = (column: string, value: CellValue, kind: CellKind) => ({
    column,
    insertSql: insert(TYPES, [{ [column]: value }])[0] ?? '',
    expected: value,
    kind,
  });
  const params = (database: string | null): ConnectParams => ({
    host: null,
    port: null,
    socketPath: null,
    user: 'tester',
    password: fake.server.options.password,
    database,
    file: null,
    ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
    options: {},
    readOnly: false,
    applicationName: 'TestApp',
    connectTimeoutMs: 5000,
    statementTimeoutMs: null,
    // The transport the fetch group wraps. The fake sends its one request per connect here, and reaches nothing.
    fetch: () => Promise.resolve(new Response(null, { status: 204 })),
  });
  const fixture: ConformanceFixture = {
    engine: fake.descriptor.info.engine,
    descriptor: fake.descriptor,
    adminParams: () => params(null),
    paramsFor: (_env, database) => params(database),
    async createDatabase(admin, name) {
      const [sql = ''] = dialect.structure({ kind: 'createDatabase', name, options: {} }, null).statements;
      await admin.execute(sql, noRows);
    },
    async dropDatabase(admin, name) {
      const [sql = ''] = dialect.structure(
        {
          kind: 'dropObject',
          ref: { connectionId: '', database: null, schema: null, name, kind: 'database' },
          cascade: false,
        },
        null,
      ).statements;
      await admin.execute(sql, noRows);
    },
    setupSql: [
      ...create(CUSTOMERS),
      ...create(ORDERS),
      ...create(TYPES),
      ...create(NOKEY),
      ...insert(CUSTOMERS, [
        { email: 'ada@example.com', name: 'Ada' },
        { email: 'linus@example.com', name: 'Linus' },
      ]),
      ...insert(ORDERS, [{ customer_id: 1, status: 'paid', total: { $t: 'decimal', v: '19.99' } }]),
      ...insert(NOKEY, [{ a: 1, b: 'one' }]),
      fakeSql.generate({ schema: 'public', name: 'suite_big' }, 100_000),
      fakeSql.createView(
        { schema: 'public', name: 'suite_view' },
        { schema: 'public', name: 'suite_customers' },
      ),
    ],
    sleepSql: (seconds) => fakeSql.sleep(seconds),
    typeSamples: [
      sample('c_int', 42, 'number'),
      sample('c_bigint', { $t: 'bigint', v: '9007199254740993' }, 'bigint'),
      sample('c_text', 'héllo wörld', 'text'),
      sample('c_bool', true, 'boolean'),
      sample('c_decimal', { $t: 'decimal', v: '1234567890123456789012345678901234567890' }, 'decimal'),
      sample('c_date', { $t: 'date', v: '2026-09-30' }, 'date'),
      sample('c_ts', { $t: 'timestamp', v: '2026-09-30 14:03:11.123', tz: false }, 'timestamp'),
      sample('c_tstz', { $t: 'timestamp', v: '2026-09-30 14:03:11.123+00', tz: true }, 'timestamp'),
      sample('c_json', { $t: 'json', v: '{"a":[1,2]}' }, 'json'),
    ],
    bigTableRows: 100_000,
  };
  return fixture;
}

const noRows = {
  signal: new AbortController().signal,
  batchSize: 1,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
};
