import type { ColumnDef, ForeignKeyDef, IndexDef, ObjectRef, TableStructure } from '@suite/contracts';

// Table structures as the drivers report them (WP 5.8 plan §2.3): a Postgres schema `public` in database `shop` with a
// key into schema `audit`, a MySQL database with a key into another database, and SQLite's unnamed keys.

export interface ColumnSpec {
  name: string;
  type?: string;
  nullable?: boolean;
}

export interface TableSpec {
  database?: string | null;
  schema?: string | null;
  columns: (string | ColumnSpec)[];
  primaryKey?: string[];
  foreignKeys?: Partial<ForeignKeyDef>[];
  uniques?: string[][];
  uniqueIndexes?: string[][];
  referencedBy?: TableStructure['referencedBy'];
  comment?: string | null;
}

function column(spec: string | ColumnSpec, ordinal: number, primaryKey: readonly string[]): ColumnDef {
  const { name, type = 'integer', nullable = false } = typeof spec === 'string' ? { name: spec } : spec;
  return {
    name,
    ordinal,
    dataType: type,
    baseType: type,
    length: null,
    precision: null,
    scale: null,
    nullable,
    default: null,
    autoIncrement: false,
    identity: null,
    generated: null,
    comment: null,
    collation: null,
    enumValues: null,
    isPrimaryKey: primaryKey.includes(name),
    foreignKey: null,
  };
}

const index = (columns: string[], i: number): IndexDef => ({
  name: `uq_${i}`,
  columns: columns.map((name) => ({ name, expression: null, order: null })),
  unique: true,
  primary: false,
  method: null,
  where: null,
});

export function structure(name: string, spec: TableSpec): TableStructure {
  const primaryKey = spec.primaryKey ?? [];
  const ref: ObjectRef = {
    connectionId: 'c1',
    database: spec.database === undefined ? 'shop' : spec.database,
    schema: spec.schema === undefined ? 'public' : spec.schema,
    name,
    kind: 'table',
  };
  return {
    ref,
    columns: spec.columns.map((c, i) => column(c, i + 1, primaryKey)),
    primaryKey: primaryKey.length > 0 ? primaryKey : null,
    indexes: (spec.uniqueIndexes ?? []).map(index),
    foreignKeys: (spec.foreignKeys ?? []).map((fk, i) => ({
      name: `${name}_fk_${i + 1}`,
      columns: [],
      referencedSchema: ref.schema,
      referencedTable: '',
      referencedColumns: [],
      onUpdate: 'noAction',
      onDelete: 'noAction',
      ...fk,
    })),
    referencedBy: spec.referencedBy ?? [],
    checks: [],
    uniques: (spec.uniques ?? []).map((columns, i) => ({ name: `${name}_uq_${i + 1}`, columns })),
    triggers: [],
    comment: spec.comment ?? null,
    info: {},
    definition: null,
  };
}

/** Postgres, database `shop`, schema `public`: every kind of key the diagram draws. */
export const postgresShop: TableStructure[] = [
  structure('customers', {
    columns: ['id', { name: 'email', type: 'text' }],
    primaryKey: ['id'],
    uniques: [['email']],
  }),
  structure('orders', {
    columns: ['id', 'customer_id', { name: 'coupon_id', nullable: true }, 'audited_by'],
    primaryKey: ['id'],
    foreignKeys: [
      {
        name: 'orders_customer_fk',
        columns: ['customer_id'],
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
      {
        name: 'orders_coupon_fk',
        columns: ['coupon_id'],
        referencedTable: 'coupons',
        referencedColumns: ['id'],
      },
      {
        name: 'orders_auditor_fk',
        columns: ['audited_by'],
        referencedSchema: 'audit',
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
    ],
  }),
  structure('coupons', { columns: ['id'], primaryKey: ['id'] }),
  structure('order_lines', { columns: ['order_id', 'line_no', 'qty'], primaryKey: ['order_id', 'line_no'] }),
  structure('shipment_lines', {
    columns: ['id', 'line_no', 'order_id'],
    primaryKey: ['id'],
    foreignKeys: [
      {
        name: 'shipment_lines_line_fk',
        columns: ['order_id', 'line_no'],
        referencedTable: 'order_lines',
        referencedColumns: ['order_id', 'line_no'],
      },
    ],
  }),
  structure('categories', {
    columns: ['id', { name: 'parent_id', nullable: true }],
    primaryKey: ['id'],
    foreignKeys: [
      {
        name: 'categories_parent_fk',
        columns: ['parent_id'],
        referencedTable: 'categories',
        referencedColumns: ['id'],
      },
    ],
  }),
  structure('user_profiles', {
    columns: ['user_id', { name: 'bio', type: 'text', nullable: true }],
    primaryKey: ['user_id'],
    foreignKeys: [
      {
        name: 'user_profiles_user_fk',
        columns: ['user_id'],
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
    ],
  }),
  structure('passports', {
    columns: ['id', 'customer_id'],
    primaryKey: ['id'],
    uniqueIndexes: [['customer_id']],
    foreignKeys: [
      {
        name: 'passports_customer_fk',
        columns: ['customer_id'],
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
    ],
  }),
  structure('notes', { columns: ['id', { name: 'body', type: 'text' }], primaryKey: ['id'] }),
];

/** MySQL, database `shop` (no schemas): a key into the same database, and one into database `warehouse`. */
export const mysqlShop: TableStructure[] = [
  structure('customers', { schema: null, columns: ['id'], primaryKey: ['id'] }),
  structure('orders', {
    schema: null,
    columns: ['id', 'customer_id', 'stock_id'],
    primaryKey: ['id'],
    foreignKeys: [
      {
        name: 'orders_customer_fk',
        columns: ['customer_id'],
        referencedSchema: null,
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
      {
        name: 'orders_stock_fk',
        columns: ['stock_id'],
        referencedSchema: 'warehouse',
        referencedTable: 'stock',
        referencedColumns: ['id'],
      },
    ],
  }),
  // A table of the same name in this database must never be taken for warehouse.stock.
  structure('stock', { schema: null, columns: ['id'], primaryKey: ['id'] }),
];

/** SQLite, database `main`: keys without names. */
export const sqliteShop: TableStructure[] = [
  structure('customers', { database: 'main', schema: null, columns: ['id'], primaryKey: ['id'] }),
  structure('orders', {
    database: 'main',
    schema: null,
    columns: ['id', 'customer_id', 'billing_id'],
    primaryKey: ['id'],
    foreignKeys: [
      {
        name: '',
        columns: ['customer_id'],
        referencedSchema: null,
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
      {
        name: '',
        columns: ['billing_id'],
        referencedSchema: null,
        referencedTable: 'customers',
        referencedColumns: ['id'],
      },
    ],
  }),
];

export const POSTGRES_SCOPE = { connectionId: 'c1', database: 'shop', schema: 'public' };
export const MYSQL_SCOPE = { connectionId: 'c1', database: 'shop', schema: null };
export const SQLITE_SCOPE = { connectionId: 'c1', database: 'main', schema: null };

/** The structures with `referencedBy` filled in from each other's keys, as a driver reports it (same scope only). */
export function linked(structures: TableStructure[]): TableStructure[] {
  return structures.map((table) => ({
    ...table,
    referencedBy: structures.flatMap((other) =>
      other.foreignKeys
        .filter((fk) => fk.referencedTable === table.ref.name && fk.referencedSchema === table.ref.schema)
        .map((fk) => ({
          schema: other.ref.schema,
          table: other.ref.name,
          name: fk.name,
          columns: fk.columns,
        })),
    ),
  }));
}
