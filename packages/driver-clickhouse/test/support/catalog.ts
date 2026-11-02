import { fakeClickhouse, rowsReply, type FakeCall, type Reply } from './fake-clickhouse';

// Recorded system.* rows for the introspection tests: a database `shop` with a MergeTree table, a Log table, a view and
// a materialized view, as ClickHouse 26.8 answers the driver's catalog queries.

const TABLE_META: [string, string][] = [
  ['name', 'String'],
  ['engine', 'String'],
  ['engine_full', 'String'],
  ['sorting_key', 'String'],
  ['primary_key', 'String'],
  ['partition_key', 'String'],
  ['sampling_key', 'String'],
  ['comment', 'String'],
  ['total_rows', 'Nullable(UInt64)'],
  ['total_bytes', 'Nullable(UInt64)'],
  ['metadata_modification_time', 'DateTime'],
  ['as_select', 'String'],
  ['create_table_query', 'String'],
];

export const ORDERS_CREATE =
  'CREATE TABLE shop.orders (`id` Int32, `customer_id` Int32, `created` Date, `total` Decimal(10, 2), ' +
  "`note` Nullable(String) COMMENT 'free text', `total_x2` Decimal(10, 2) MATERIALIZED total * 2, " +
  "`label` String ALIAS concat('#', toString(id)), `scratch` String EPHEMERAL, " +
  'INDEX ix (customer_id, created) TYPE minmax GRANULARITY 1, INDEX ix_expr lower(note) TYPE bloom_filter GRANULARITY 4, ' +
  'CONSTRAINT orders_total_positive CHECK total >= 0, CONSTRAINT orders_id CHECK (id > 0) AND (id < 1000000)) ' +
  "ENGINE = MergeTree PARTITION BY toYYYYMM(created) ORDER BY (customer_id, id) TTL created + toIntervalDay(30) SETTINGS index_granularity = 8192 COMMENT 'Orders'";

const tableRow = (name: string, engine: string, extra: Partial<Record<string, unknown>> = {}) => [
  name,
  engine,
  extra.engine_full ?? engine,
  extra.sorting_key ?? '',
  extra.primary_key ?? '',
  extra.partition_key ?? '',
  extra.sampling_key ?? '',
  extra.comment ?? '',
  extra.total_rows ?? null,
  extra.total_bytes ?? null,
  '2026-10-28T12:00:00Z',
  extra.as_select ?? '',
  extra.create_table_query ?? `CREATE TABLE shop.${name} (\`a\` String) ENGINE = ${engine}`,
];

export const TABLES = [
  tableRow('orders', 'MergeTree', {
    engine_full:
      'MergeTree PARTITION BY toYYYYMM(created) ORDER BY (customer_id, id) TTL created + toIntervalDay(30) SETTINGS index_granularity = 8192',
    sorting_key: 'customer_id, id',
    primary_key: 'customer_id, id',
    partition_key: 'toYYYYMM(created)',
    comment: 'Orders',
    total_rows: '1234',
    total_bytes: '2048',
    create_table_query: ORDERS_CREATE,
  }),
  tableRow('nokey', 'Log'),
  tableRow('v', 'View', {
    as_select: 'SELECT 1 AS a',
    create_table_query: 'CREATE VIEW shop.v (`a` UInt8) AS SELECT 1 AS a',
  }),
  tableRow('mv', 'MaterializedView', {
    as_select: 'SELECT a FROM shop.nokey',
    create_table_query:
      'CREATE MATERIALIZED VIEW shop.mv TO shop.nokey (`a` String) AS SELECT a FROM shop.nokey',
  }),
];

const COLUMN_META: [string, string][] = [
  ['table', 'String'],
  ['name', 'String'],
  ['type', 'String'],
  ['default_kind', 'String'],
  ['default_expression', 'String'],
  ['comment', 'String'],
  ['is_in_primary_key', 'UInt8'],
  ['position', 'UInt64'],
];

const col = (
  table: string,
  name: string,
  type: string,
  position: number,
  extra: { kind?: string; expr?: string; comment?: string; pk?: number } = {},
) => [
  table,
  name,
  type,
  extra.kind ?? '',
  extra.expr ?? '',
  extra.comment ?? '',
  extra.pk ?? 0,
  String(position),
];

export const COLUMNS = [
  col('mv', 'a', 'String', 1),
  col('nokey', 'a', 'String', 1),
  col('orders', 'id', 'Int32', 1, { pk: 1 }),
  col('orders', 'customer_id', 'Int32', 2, { pk: 1 }),
  col('orders', 'created', 'Date', 3, { kind: 'DEFAULT', expr: 'today()' }),
  col('orders', 'total', 'Decimal(10, 2)', 4),
  col('orders', 'note', 'Nullable(String)', 5, { comment: 'free text' }),
  col('orders', 'total_x2', 'Decimal(10, 2)', 6, { kind: 'MATERIALIZED', expr: 'total * 2' }),
  col('orders', 'label', 'String', 7, { kind: 'ALIAS', expr: "concat('#', toString(id))" }),
  col('orders', 'scratch', 'String', 8, { kind: 'EPHEMERAL' }),
  col('orders', 'state', "LowCardinality(Nullable(Enum8('new' = 1, 'it\\'s' = 2)))", 9),
  col('orders', 'code', 'FixedString(4)', 10),
  col('v', 'a', 'UInt8', 1),
];

export const INDICES = [
  ['orders', 'ix', 'minmax', 'customer_id, created', '1'],
  ['orders', 'ix_expr', 'bloom_filter', 'lower(note)', '4'],
];

const INDEX_META: [string, string][] = [
  ['table', 'String'],
  ['name', 'String'],
  ['type', 'String'],
  ['expr', 'String'],
  ['granularity', 'UInt64'],
];

/** Only the rows of the table a query names with `{name:String}`, as the server would answer. */
const scoped = (call: FakeCall, rows: unknown[][]) =>
  call.settings.param_name === undefined ? rows : rows.filter((row) => row[0] === call.settings.param_name);

export function catalogAnswer(call: FakeCall, more: unknown[][] = []): Reply | null {
  const { sql } = call;
  if (sql.includes('FROM system.tables') && sql.startsWith('SELECT name, engine, engine_full'))
    return rowsReply(TABLE_META, scoped(call, [...TABLES, ...more]));
  if (sql.includes('FROM system.tables') && sql.startsWith('SELECT total_rows'))
    return rowsReply([['total_rows', 'Nullable(UInt64)']], [['1234']]);
  if (sql.includes('FROM system.tables'))
    return rowsReply(
      [
        ['name', 'String'],
        ['engine', 'String'],
        ['comment', 'String'],
        ['total_rows', 'Nullable(UInt64)'],
        ['total_bytes', 'Nullable(UInt64)'],
      ],
      [...TABLES, ...more].map((row) => [row[0], row[1], row[7], row[8], row[9]]),
    );
  if (sql.includes('FROM system.columns AS c'))
    return rowsReply(
      [
        ['table', 'String'],
        ['name', 'String'],
        ['type', 'String'],
        ['engine', 'String'],
      ],
      COLUMNS.map((row) => [row[0], row[1], row[2], TABLES.find((t) => t[0] === row[0])?.[1] ?? 'MergeTree']),
    );
  if (sql.includes('FROM system.columns')) return rowsReply(COLUMN_META, scoped(call, COLUMNS));
  if (sql.includes('FROM system.data_skipping_indices')) return rowsReply(INDEX_META, scoped(call, INDICES));
  if (sql.includes('FROM system.databases'))
    return rowsReply([['name', 'String']], [['default'], ['shop'], ['system']]);
  if (sql.includes('FROM system.functions') && sql.startsWith('SELECT create_query'))
    return rowsReply([['create_query', 'String']], [['CREATE FUNCTION f AS (x) -> x + 1']]);
  if (sql.includes('FROM system.functions')) return rowsReply([['name', 'String']], [['f']]);
  if (sql.startsWith('SHOW CREATE'))
    return rowsReply(
      [['statement', 'String']],
      [
        [
          sql.startsWith('SHOW CREATE DATABASE')
            ? 'CREATE DATABASE shop\nENGINE = Atomic'
            : "CREATE TABLE shop.orders\n(\n    `id` Int32\n)\nENGINE = S3('https://bucket/x', 'key', '[HIDDEN]')\nORDER BY id",
        ],
      ],
    );
  return null;
}

export const catalogFake = (more: unknown[][] = []) =>
  fakeClickhouse({ answer: (call) => catalogAnswer(call, more) });

/** More MergeTree tables, for the statement-count test. */
export const extraTables = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    tableRow(`extra_${i}`, 'MergeTree', { primary_key: 'a', sorting_key: 'a' }),
  );
