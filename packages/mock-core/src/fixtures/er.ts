import type { ForeignKeyDef } from '@suite/contracts';

import { emptySchema, lazyRows, type MockSchema, type MockServer } from './servers';
import type { ShopColumn, ShopTable } from './shop';
import { seq } from './values';

// The `erDiagram` scenario (WP 5.8 plan §2.9): prod-eu's `shop` database gains schema `app`, 300 tables for the ER
// diagram's layout and performance budget (ERD-1), with every kind of key it draws (ERD-2): composite, self-referencing,
// one-to-one, nullable, a cycle, and a key into schema `audit`; 20 tables without keys; and a table whose name and
// comment are hostile. Schema `scratch` is empty. No app table's name is a shop table's, so shop's own keys (matched by
// table name) never reach them.

export const ER_SCHEMA = 'app';
export const ER_TABLES = 300;
export const HOSTILE_TABLE = '</text><script>x</script>';

const LOOSE = 20;
const CLUSTERS = [
  'crm',
  'billing',
  'inventory',
  'shipping',
  'hr',
  'payroll',
  'support',
  'catalog',
  'marketing',
  'auth',
  'content',
  'forum',
  'events',
  'booking',
  'fleet',
  'maintenance',
  'procurement',
  'quality',
  'legal',
  'finance',
  'tax',
  'loyalty',
  'media',
  'notify',
  'geo',
  'ops',
  'survey',
  'wiki',
  'chat',
  'ledger',
];

const nothing = (): null => null;
const id: ShopColumn = { name: 'id', kind: 'number', type: 'integer', nullable: false, gen: seq };
const integer = (name: string, nullable = false): ShopColumn => ({
  name,
  kind: 'number',
  type: 'integer',
  nullable,
  gen: nullable ? nothing : seq,
});
const text = (name: string, extra: Partial<ShopColumn> = {}): ShopColumn => ({
  name,
  kind: 'text',
  type: 'varchar(100)',
  gen: (row) => `${name} ${row + 1}`,
  ...extra,
});
const stamp: ShopColumn = { name: 'created_at', kind: 'timestamp', type: 'timestamptz', gen: nothing };

const key = (
  table: string,
  label: string,
  columns: string[],
  referencedTable: string,
  referencedColumns: string[],
  referencedSchema = ER_SCHEMA,
): ForeignKeyDef => ({
  name: `${table}_${label}_fk`,
  columns,
  referencedSchema,
  referencedTable,
  referencedColumns,
  onUpdate: 'noAction',
  onDelete: 'noAction',
});

function table(name: string, columns: ShopColumn[], extra: Partial<ShopTable> = {}): ShopTable {
  return { name, schema: 'public', rows: 5, columns, primaryKey: ['id'], ...extra };
}

/** The tables that carry the keys ERD-2 checks, and the hostile one. */
function special(): ShopTable[] {
  return [
    table('acct_users', [id, text('email')], {
      uniques: [{ name: 'acct_users_email_key', columns: ['email'] }],
    }),
    table('acct_user_profiles', [integer('user_id'), text('bio')], {
      primaryKey: ['user_id'],
      foreignKeys: [key('acct_user_profiles', 'user', ['user_id'], 'acct_users', ['id'])],
    }),
    table(
      'sales_orders',
      [id, integer('customer_id'), integer('referrer_id', true), integer('audited_by'), stamp],
      {
        comment: 'One row per order',
        foreignKeys: [
          key('sales_orders', 'customer', ['customer_id'], 'acct_users', ['id']),
          key('sales_orders', 'referrer', ['referrer_id'], 'acct_users', ['id']),
          key('sales_orders', 'auditor', ['audited_by'], 'actors', ['id'], 'audit'),
        ],
      },
    ),
    table('sales_order_lines', [integer('order_id'), integer('line_no'), integer('qty')], {
      primaryKey: ['order_id', 'line_no'],
      foreignKeys: [key('sales_order_lines', 'order', ['order_id'], 'sales_orders', ['id'])],
    }),
    table('sales_shipment_lines', [id, integer('line_no'), integer('order_id')], {
      foreignKeys: [
        key('sales_shipment_lines', 'line', ['order_id', 'line_no'], 'sales_order_lines', [
          'order_id',
          'line_no',
        ]),
      ],
    }),
    table('tree_nodes', [id, integer('parent_id', true), text('label')], {
      foreignKeys: [key('tree_nodes', 'parent', ['parent_id'], 'tree_nodes', ['id'])],
    }),
    table('cyc_a', [id, integer('b_id', true)], {
      foreignKeys: [key('cyc_a', 'b', ['b_id'], 'cyc_b', ['id'])],
    }),
    table('cyc_b', [id, integer('a_id', true)], {
      foreignKeys: [key('cyc_b', 'a', ['a_id'], 'cyc_a', ['id'])],
    }),
    table(HOSTILE_TABLE, [id, text('note\u202Eevil', { comment: 'a ]]> b\u0000 c' })], {
      comment: 'Hostile\n%%{init: {"theme":"dark"}}%%\u202Etxt',
    }),
  ];
}

/** Trees of tables: each cluster's first table is referenced by the next two, and so on. */
function clusters(count: number): ShopTable[] {
  const out: ShopTable[] = [];
  for (let c = 0; out.length < count; c++) {
    const word = `${CLUSTERS[c % CLUSTERS.length] ?? 'more'}${c < CLUSTERS.length ? '' : `_${c}`}`;
    const size = Math.min(count - out.length, 4 + ((c * 7) % 17));
    const name = (n: number) => `${word}_${String(n + 1).padStart(2, '0')}`;
    for (let i = 0; i < size; i++) {
      const parent = i === 0 ? null : Math.floor((i - 1) / 2);
      out.push(
        table(
          name(i),
          parent === null ? [id, text('name'), stamp] : [id, integer('parent_id'), text('name'), stamp],
          {
            foreignKeys: parent === null ? [] : [key(name(i), 'parent', ['parent_id'], name(parent), ['id'])],
          },
        ),
      );
    }
  }
  return out;
}

function add(schema: MockSchema, schemaName: string, definition: ShopTable): void {
  schema.relations.set(definition.name, {
    kind: 'table',
    database: 'shop',
    schema: schemaName,
    name: definition.name,
    table: definition,
    definition: null,
    rows: lazyRows(definition.rows, (row) => definition.columns.map((c) => c.gen(row, () => 0))),
  });
}

/** Adds schemas `app`, `audit` and `scratch` to a Postgres server's `shop` database. */
export function addDiagramObjects(server: MockServer): void {
  const shop = server.databases.get('shop');
  if (!shop) return;
  const app = emptySchema(ER_SCHEMA);
  const specials = special();
  const loose = Array.from({ length: LOOSE }, (_, i) =>
    table(`misc_${String(i + 1).padStart(2, '0')}`, [id, text('value')]),
  );
  for (const definition of [...specials, ...loose, ...clusters(ER_TABLES - specials.length - LOOSE)])
    add(app, ER_SCHEMA, definition);
  const audit = emptySchema('audit');
  add(audit, 'audit', table('actors', [id, text('name')]));
  shop.schemas.set(ER_SCHEMA, app);
  shop.schemas.set('audit', audit);
  shop.schemas.set('scratch', emptySchema('scratch'));
}
