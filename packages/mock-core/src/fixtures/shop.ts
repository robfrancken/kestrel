import type { CellKind, FkAction, ForeignKeyDef, TriggerDef } from '@suite/contracts';

import {
  array,
  bigint,
  binary,
  bool,
  date,
  decimal,
  email,
  int,
  interval,
  json,
  name,
  nullable,
  oneOf,
  point,
  real,
  ref,
  seq,
  time,
  timestamp,
  uuid,
  uuidOf,
  words,
  type Gen,
} from './values';

// The `shop` schema every mock connection serves (WP 0.2 item 7): about 30 tables covering every CellKind, foreign
// keys, views, a materialized view, routines, a trigger, a sequence, enum types and a table without a key. Types are
// written for Postgres; engines.ts derives the MySQL and SQLite ones.

export interface ShopColumn {
  name: string;
  kind: CellKind;
  /** Postgres type. */
  type: string;
  nullable?: boolean;
  default?: string;
  autoIncrement?: boolean;
  comment?: string;
  enumValues?: string[];
  fk?: { table: string; column: string; onDelete?: FkAction };
  gen: Gen;
}

export interface ShopTable {
  name: string;
  schema: 'public' | 'analytics';
  comment?: string;
  rows: number;
  columns: ShopColumn[];
  primaryKey: string[] | null;
  uniques?: { name: string; columns: string[] }[];
  indexes?: { name: string; columns: string[]; unique?: boolean }[];
  checks?: { name: string; expression: string }[];
  triggers?: TriggerDef[];
  /** Table-level keys (composite, or into another schema), after the columns' own `fk`s (WP 5.8's fixture). */
  foreignKeys?: ForeignKeyDef[];
}

export interface ShopView {
  name: string;
  schema: 'public' | 'analytics';
  kind: 'view' | 'materializedView';
  /** The table whose rows and columns the view shows. */
  base: string;
  columns: string[];
  definition: string;
}

export interface ShopRoutine {
  name: string;
  kind: 'function' | 'procedure';
  signature: string;
  definition: string;
}

const ORDER_STATUS = ['pending', 'paid', 'shipped', 'delivered', 'cancelled', 'refunded'];
const PAYMENT_METHOD = ['card', 'paypal', 'bank_transfer', 'gift_card'];
const COUNTRIES = ['NZ', 'AU', 'US', 'GB', 'DE', 'FR', 'JP', 'CA', 'NL', 'SE'];

const id = (comment?: string): ShopColumn => ({
  name: 'id',
  kind: 'number',
  type: 'integer',
  nullable: false,
  autoIncrement: true,
  default: "nextval('id_seq'::regclass)",
  gen: seq,
  ...(comment ? { comment } : {}),
});
const col = (
  name: string,
  kind: CellKind,
  type: string,
  gen: Gen,
  extra: Partial<ShopColumn> = {},
): ShopColumn => ({
  name,
  kind,
  type,
  gen,
  ...extra,
});
const fk = (
  name: string,
  table: string,
  rows: number,
  onDelete: FkAction = 'noAction',
  nullableFk = false,
): ShopColumn =>
  col(name, 'number', 'integer', nullableFk ? nullable(0.2, ref(rows)) : ref(rows), {
    nullable: nullableFk,
    fk: { table, column: 'id', onDelete },
  });
const created = col('created_at', 'timestamp', 'timestamptz', timestamp(true), {
  nullable: false,
  default: 'now()',
});

const ROWS = {
  customers: 500,
  products: 300,
  orders: 2000,
  categories: 24,
  warehouses: 6,
  suppliers: 40,
  employees: 60,
};

export const SHOP_TABLES: ShopTable[] = [
  {
    name: 'countries',
    schema: 'public',
    rows: COUNTRIES.length,
    primaryKey: ['code'],
    columns: [
      col('code', 'text', 'char(2)', (row) => COUNTRIES[row] ?? 'XX', { nullable: false }),
      col('name', 'text', 'varchar(100)', (row) => `Country ${COUNTRIES[row] ?? row}`, { nullable: false }),
    ],
  },
  {
    name: 'customers',
    schema: 'public',
    comment: 'People who have created an account',
    rows: ROWS.customers,
    primaryKey: ['id'],
    uniques: [{ name: 'customers_email_key', columns: ['email'] }],
    indexes: [{ name: 'customers_country_idx', columns: ['country_code'] }],
    columns: [
      id(),
      col('email', 'text', 'varchar(255)', email(), { nullable: false }),
      col('full_name', 'text', 'varchar(200)', name, { nullable: false }),
      col(
        'phone',
        'text',
        'varchar(32)',
        nullable(0.3, (row) => `+64 21 ${String(100000 + row)}`),
      ),
      col('country_code', 'text', 'char(2)', oneOf(COUNTRIES), {
        fk: { table: 'countries', column: 'code' },
      }),
      col('is_active', 'boolean', 'boolean', bool(0.9), { nullable: false, default: 'true' }),
      col('loyalty_points', 'number', 'integer', int(0, 5000), { nullable: false, default: '0' }),
      col(
        'preferences',
        'json',
        'jsonb',
        json((_r, rng) => ({ newsletter: rng() < 0.5, theme: rng() < 0.5 ? 'dark' : 'light' })),
      ),
      created,
    ],
  },
  {
    name: 'addresses',
    schema: 'public',
    rows: 700,
    primaryKey: ['id'],
    columns: [
      id(),
      fk('customer_id', 'customers', ROWS.customers, 'cascade'),
      col(
        'line1',
        'text',
        'varchar(200)',
        (row) => `${row + 1} ${['Queen', 'King', 'High', 'Main'][row % 4] ?? ''} Street`,
        { nullable: false },
      ),
      col(
        'city',
        'text',
        'varchar(100)',
        oneOf(['Wellington', 'Auckland', 'Sydney', 'Berlin', 'Tokyo', 'Toronto']),
      ),
      col('postal_code', 'text', 'varchar(16)', (row) => String(1000 + (row % 9000))),
      col('country_code', 'text', 'char(2)', oneOf(COUNTRIES), {
        fk: { table: 'countries', column: 'code' },
      }),
      col('is_default', 'boolean', 'boolean', bool(0.6), { nullable: false, default: 'false' }),
    ],
  },
  {
    name: 'categories',
    schema: 'public',
    rows: ROWS.categories,
    primaryKey: ['id'],
    uniques: [{ name: 'categories_slug_key', columns: ['slug'] }],
    columns: [
      id(),
      col('parent_id', 'number', 'integer', (row, rng) => (row < 6 ? null : 1 + Math.floor(rng() * 6)), {
        fk: { table: 'categories', column: 'id', onDelete: 'setNull' },
      }),
      col('name', 'text', 'varchar(100)', (row) => `Category ${row + 1}`, { nullable: false }),
      col('slug', 'text', 'varchar(100)', (row) => `category-${row + 1}`, { nullable: false }),
    ],
  },
  {
    name: 'products',
    schema: 'public',
    comment: 'Everything the shop sells',
    rows: ROWS.products,
    primaryKey: ['id'],
    uniques: [{ name: 'products_sku_key', columns: ['sku'] }],
    indexes: [{ name: 'products_category_status_idx', columns: ['category_id', 'status'] }],
    checks: [{ name: 'products_price_check', expression: '(price >= (0)::numeric)' }],
    columns: [
      id(),
      col('sku', 'text', 'varchar(32)', (row) => `SKU-${String(row + 1).padStart(5, '0')}`, {
        nullable: false,
      }),
      col('name', 'text', 'varchar(200)', words(2), { nullable: false }),
      // Row 0's description is 300 KB, so result windows show it as a `large` value (spec 01 §4.3).
      col('description', 'text', 'text', (row, rng) =>
        row === 0 ? 'Long description. '.repeat(17_000) : words(12)(row, rng),
      ),
      fk('category_id', 'categories', ROWS.categories, 'setNull', true),
      col('price', 'decimal', 'numeric(10,2)', decimal(1, 500), { nullable: false }),
      col('weight_kg', 'number', 'real', real(0.05, 40)),
      col('tags', 'array', 'text[]', array(['new', 'sale', 'eco', 'gift', 'limited'])),
      col('status', 'enum', 'product_status', oneOf(['draft', 'active', 'archived']), {
        nullable: false,
        enumValues: ['draft', 'active', 'archived'],
        default: "'draft'::product_status",
      }),
      created,
      col('updated_at', 'timestamp', 'timestamptz', timestamp(true)),
    ],
  },
  {
    name: 'product_images',
    schema: 'public',
    rows: 450,
    primaryKey: ['id'],
    columns: [
      id(),
      fk('product_id', 'products', ROWS.products, 'cascade'),
      col('url', 'text', 'text', (row) => `https://cdn.example.com/p/${row + 1}.jpg`, { nullable: false }),
      col('thumbnail', 'binary', 'bytea', binary(2048)),
      col('position', 'number', 'smallint', int(0, 5), { nullable: false, default: '0' }),
    ],
  },
  {
    name: 'warehouses',
    schema: 'public',
    rows: ROWS.warehouses,
    primaryKey: ['id'],
    columns: [
      id(),
      col('name', 'text', 'varchar(100)', (row) => `Warehouse ${row + 1}`, { nullable: false }),
      col('location', 'other', 'point', point),
      col('opens_at', 'time', 'time', time),
    ],
  },
  {
    name: 'inventory',
    schema: 'public',
    comment: 'Stock per product and warehouse (composite key)',
    rows: 900,
    primaryKey: ['product_id', 'warehouse_id'],
    columns: [
      col('product_id', 'number', 'integer', (row) => (row % ROWS.products) + 1, {
        nullable: false,
        fk: { table: 'products', column: 'id', onDelete: 'cascade' },
      }),
      col('warehouse_id', 'number', 'integer', (row) => Math.floor(row / ROWS.products) + 1, {
        nullable: false,
        fk: { table: 'warehouses', column: 'id' },
      }),
      col('quantity', 'number', 'integer', int(0, 400), { nullable: false }),
      col('updated_at', 'timestamp', 'timestamptz', timestamp(true)),
    ],
  },
  {
    name: 'orders',
    schema: 'public',
    rows: ROWS.orders,
    primaryKey: ['id'],
    indexes: [{ name: 'orders_customer_status_idx', columns: ['customer_id', 'status'] }],
    checks: [{ name: 'orders_total_check', expression: '(total >= (0)::numeric)' }],
    triggers: [
      {
        name: 'orders_set_updated_at',
        timing: 'BEFORE',
        events: ['UPDATE'],
        definition: 'EXECUTE FUNCTION set_updated_at()',
        enabled: true,
      },
    ],
    columns: [
      id(),
      fk('customer_id', 'customers', ROWS.customers, 'cascade'),
      col('status', 'enum', 'order_status', oneOf(ORDER_STATUS), {
        nullable: false,
        enumValues: ORDER_STATUS,
        default: "'pending'::order_status",
      }),
      col('ordered_at', 'timestamp', 'timestamptz', timestamp(true), { nullable: false }),
      col('shipped_on', 'date', 'date', nullable(0.3, date())),
      col('total', 'decimal', 'numeric(12,2)', decimal(5, 2500), { nullable: false }),
      col('currency', 'text', 'char(3)', oneOf(['NZD', 'AUD', 'USD', 'EUR']), {
        nullable: false,
        default: "'NZD'",
      }),
      col('notes', 'text', 'text', nullable(0.8, words(6))),
      col('updated_at', 'timestamp', 'timestamptz', timestamp(true)),
    ],
  },
  {
    name: 'order_items',
    schema: 'public',
    rows: 5000,
    primaryKey: ['id'],
    columns: [
      id(),
      fk('order_id', 'orders', ROWS.orders, 'cascade'),
      fk('product_id', 'products', ROWS.products),
      col('quantity', 'number', 'integer', int(1, 6), { nullable: false }),
      col('unit_price', 'decimal', 'numeric(10,2)', decimal(1, 500), { nullable: false }),
      col('discount', 'decimal', 'numeric(5,2)', nullable(0.7, decimal(0, 30))),
    ],
  },
  {
    name: 'payments',
    schema: 'public',
    rows: 1900,
    primaryKey: ['id'],
    columns: [
      col('id', 'uuid', 'uuid', uuid('payments'), { nullable: false, default: 'gen_random_uuid()' }),
      fk('order_id', 'orders', ROWS.orders, 'cascade'),
      col('amount', 'decimal', 'numeric(12,2)', decimal(5, 2500), { nullable: false }),
      col('method', 'enum', 'payment_method', oneOf(PAYMENT_METHOD), {
        nullable: false,
        enumValues: PAYMENT_METHOD,
      }),
      col('paid_at', 'timestamp', 'timestamp', timestamp(false), { nullable: false }),
      col('external_ref', 'text', 'varchar(64)', (row) => `ch_${(row * 7919).toString(36)}`),
    ],
  },
  {
    name: 'refunds',
    schema: 'public',
    rows: 80,
    primaryKey: ['id'],
    columns: [
      id(),
      col('payment_id', 'uuid', 'uuid', (_row, rng) => uuidOf('payments', Math.floor(rng() * 1900)), {
        nullable: false,
        fk: { table: 'payments', column: 'id' },
      }),
      col('amount', 'decimal', 'numeric(12,2)', decimal(5, 300), { nullable: false }),
      col('reason', 'text', 'text', oneOf(['damaged', 'late', 'changed mind', 'wrong size'])),
      col('refunded_at', 'timestamp', 'timestamptz', timestamp(true)),
    ],
  },
  {
    name: 'shipments',
    schema: 'public',
    rows: 1500,
    primaryKey: ['id'],
    columns: [
      id(),
      fk('order_id', 'orders', ROWS.orders, 'cascade'),
      col('carrier', 'text', 'varchar(50)', oneOf(['NZ Post', 'DHL', 'FedEx', 'UPS'])),
      col('tracking_number', 'text', 'varchar(64)', (row) => `TRK${String(row * 104729).padStart(12, '0')}`),
      col('shipped_at', 'timestamp', 'timestamptz', timestamp(true)),
      col('delivery_window', 'interval', 'interval', interval),
    ],
  },
  {
    name: 'carts',
    schema: 'public',
    rows: 120,
    primaryKey: ['id'],
    columns: [
      col('id', 'uuid', 'uuid', uuid('carts'), { nullable: false }),
      fk('customer_id', 'customers', ROWS.customers, 'cascade', true),
      created,
      col('expires_at', 'timestamp', 'timestamptz', timestamp(true)),
    ],
  },
  {
    name: 'reviews',
    schema: 'public',
    rows: 800,
    primaryKey: ['id'],
    checks: [{ name: 'reviews_rating_check', expression: '((rating >= 1) AND (rating <= 5))' }],
    columns: [
      id(),
      fk('product_id', 'products', ROWS.products, 'cascade'),
      fk('customer_id', 'customers', ROWS.customers, 'setNull', true),
      col('rating', 'number', 'smallint', int(1, 5), { nullable: false }),
      col('body', 'text', 'text', nullable(0.2, words(15))),
      created,
    ],
  },
  {
    name: 'coupons',
    schema: 'public',
    rows: 30,
    primaryKey: ['code'],
    columns: [
      col('code', 'text', 'varchar(32)', (row) => `SAVE${(row + 1) * 5}`, { nullable: false }),
      col('discount_percent', 'decimal', 'numeric(5,2)', decimal(5, 50)),
      col('valid_from', 'date', 'date', date()),
      col('valid_to', 'date', 'date', nullable(0.3, date())),
      col('max_uses', 'number', 'integer', nullable(0.5, int(10, 1000))),
    ],
  },
  {
    name: 'suppliers',
    schema: 'public',
    rows: ROWS.suppliers,
    primaryKey: ['id'],
    columns: [
      id(),
      col('name', 'text', 'varchar(200)', (row, rng) => `${words(1)(row, rng) as string} Supplies Ltd`, {
        nullable: false,
      }),
      col('contact_email', 'text', 'varchar(255)', email('supplier.example.com')),
      col('phone', 'text', 'varchar(32)', (row) => `+61 2 ${String(90000000 + row)}`),
    ],
  },
  {
    name: 'product_suppliers',
    schema: 'public',
    rows: 400,
    primaryKey: ['product_id', 'supplier_id'],
    columns: [
      col('product_id', 'number', 'integer', (row) => (row % ROWS.products) + 1, {
        nullable: false,
        fk: { table: 'products', column: 'id', onDelete: 'cascade' },
      }),
      col(
        'supplier_id',
        'number',
        'integer',
        (row) => (Math.floor(row / ROWS.products) % ROWS.suppliers) + 1,
        {
          nullable: false,
          fk: { table: 'suppliers', column: 'id' },
        },
      ),
      col('cost', 'decimal', 'numeric(10,2)', decimal(1, 300), { nullable: false }),
    ],
  },
  {
    name: 'employees',
    schema: 'public',
    rows: ROWS.employees,
    primaryKey: ['id'],
    columns: [
      id(),
      col('full_name', 'text', 'varchar(200)', name, { nullable: false }),
      col('email', 'text', 'varchar(255)', email('shop.example.com'), { nullable: false }),
      col('manager_id', 'number', 'integer', (row, rng) => (row < 5 ? null : 1 + Math.floor(rng() * 5)), {
        fk: { table: 'employees', column: 'id', onDelete: 'setNull' },
      }),
      col('hired_on', 'date', 'date', date(3000)),
      col('salary', 'decimal', 'numeric(10,2)', decimal(45_000, 180_000)),
    ],
  },
  {
    name: 'store_hours',
    schema: 'public',
    rows: 7,
    primaryKey: ['weekday'],
    columns: [
      col('weekday', 'number', 'smallint', seq, { nullable: false }),
      col('opens_at', 'time', 'time', time),
      col('closes_at', 'time', 'time', time),
    ],
  },
  {
    name: 'audit_log',
    schema: 'public',
    comment: 'Ids above 2^53, as bigint',
    rows: 600,
    primaryKey: ['id'],
    columns: [
      col('id', 'bigint', 'bigint', bigint, { nullable: false }),
      col('table_name', 'text', 'varchar(64)', oneOf(['orders', 'customers', 'products'])),
      col('action', 'text', 'varchar(16)', oneOf(['INSERT', 'UPDATE', 'DELETE'])),
      col('changed_at', 'timestamp', 'timestamptz', timestamp(true)),
      col(
        'old_data',
        'json',
        'jsonb',
        nullable(
          0.4,
          json((row) => ({ id: row, status: 'pending' })),
        ),
      ),
      col(
        'new_data',
        'json',
        'jsonb',
        json((row) => ({ id: row, status: 'paid' })),
      ),
      col('actor', 'text', 'varchar(64)', oneOf(['system', 'ada', 'grace', 'api'])),
    ],
  },
  {
    name: 'newsletter_subscribers',
    schema: 'public',
    rows: 350,
    primaryKey: ['email'],
    columns: [
      col('email', 'text', 'varchar(255)', email('mail.example.com'), { nullable: false }),
      col('subscribed_at', 'timestamp', 'timestamptz', timestamp(true)),
      col('confirmed', 'boolean', 'boolean', bool(0.7)),
    ],
  },
  {
    name: 'tax_rates',
    schema: 'public',
    rows: COUNTRIES.length,
    primaryKey: ['country_code'],
    columns: [
      col('country_code', 'text', 'char(2)', (row) => COUNTRIES[row] ?? 'XX', {
        nullable: false,
        fk: { table: 'countries', column: 'code' },
      }),
      col('rate', 'decimal', 'numeric(5,4)', decimal(0, 0.25, 4), { nullable: false }),
      col('effective_from', 'date', 'date', date()),
    ],
  },
  {
    name: 'gift_cards',
    schema: 'public',
    rows: 90,
    primaryKey: ['id'],
    columns: [
      col('id', 'uuid', 'uuid', uuid('gift_cards'), { nullable: false }),
      col('code', 'text', 'varchar(20)', (row) => `GIFT-${(row * 2654435761) % 1_000_000}`, {
        nullable: false,
      }),
      col('balance', 'decimal', 'numeric(10,2)', decimal(0, 200)),
      col('expires_on', 'date', 'date', date(900)),
      col('pin_hash', 'binary', 'bytea', binary(32)),
    ],
  },
  {
    name: 'currency_rates',
    schema: 'public',
    rows: 4,
    primaryKey: ['currency'],
    columns: [
      col('currency', 'text', 'char(3)', (row) => ['NZD', 'AUD', 'USD', 'EUR'][row] ?? 'XXX', {
        nullable: false,
      }),
      col('rate', 'decimal', 'numeric(12,6)', decimal(0.5, 1.5, 6), { nullable: false }),
      col('as_of', 'date', 'date', date(30)),
    ],
  },
  {
    name: 'settings_kv',
    schema: 'public',
    rows: 12,
    primaryKey: ['key'],
    columns: [
      col('key', 'text', 'varchar(100)', (row) => `setting.${row + 1}`, { nullable: false }),
      col(
        'value',
        'json',
        'jsonb',
        json((row) => ({ enabled: row % 2 === 0, limit: row * 10 })),
      ),
    ],
  },
  {
    name: 'event_log',
    schema: 'public',
    comment: 'Append-only log with no primary or unique key, so the grid cannot edit it',
    rows: 1000,
    primaryKey: null,
    columns: [
      col('occurred_at', 'timestamp', 'timestamptz', timestamp(true)),
      col('level', 'text', 'varchar(8)', oneOf(['debug', 'info', 'warn', 'error'])),
      col('message', 'text', 'text', words(8)),
      col(
        'payload',
        'json',
        'jsonb',
        nullable(
          0.5,
          json((row) => ({ request: row })),
        ),
      ),
    ],
  },
  {
    name: 'page_views',
    schema: 'analytics',
    rows: 20_000,
    primaryKey: ['id'],
    columns: [
      col('id', 'bigint', 'bigint', (row) => ({ $t: 'bigint', v: String(row + 1) }), { nullable: false }),
      col('session_id', 'uuid', 'uuid', (_row, rng) => uuidOf('sessions', Math.floor(rng() * 3000))),
      col('path', 'text', 'text', oneOf(['/', '/products', '/cart', '/checkout', '/account'])),
      col(
        'referrer',
        'text',
        'text',
        nullable(0.5, oneOf(['https://search.example', 'https://social.example'])),
      ),
      col('viewed_at', 'timestamp', 'timestamptz', timestamp(true, 60)),
      col('duration', 'interval', 'interval', interval),
    ],
  },
  {
    name: 'sessions',
    schema: 'analytics',
    rows: 3000,
    primaryKey: ['id'],
    columns: [
      col('id', 'uuid', 'uuid', uuid('sessions'), { nullable: false }),
      fk('customer_id', 'customers', ROWS.customers, 'setNull', true),
      col('started_at', 'timestamp', 'timestamptz', timestamp(true, 60)),
      col('user_agent', 'text', 'text', oneOf(['Firefox', 'Chrome', 'Safari', 'Edge'])),
    ],
  },
];

export const SHOP_VIEWS: ShopView[] = [
  {
    name: 'active_products',
    schema: 'public',
    kind: 'view',
    base: 'products',
    columns: ['id', 'sku', 'name', 'price', 'status'],
    definition: "SELECT id, sku, name, price, status FROM products WHERE status = 'active'::product_status",
  },
  {
    name: 'customer_contacts',
    schema: 'public',
    kind: 'view',
    base: 'customers',
    columns: ['id', 'full_name', 'email', 'phone'],
    definition: 'SELECT id, full_name, email, phone FROM customers WHERE is_active',
  },
  {
    name: 'monthly_sales',
    schema: 'public',
    kind: 'materializedView',
    base: 'orders',
    columns: ['id', 'ordered_at', 'total', 'currency'],
    definition: "SELECT date_trunc('month', ordered_at) AS month, sum(total) AS total FROM orders GROUP BY 1",
  },
];

export const SHOP_ROUTINES: ShopRoutine[] = [
  {
    name: 'order_total',
    kind: 'function',
    signature: 'order_id integer',
    definition: 'SELECT sum(quantity * unit_price) FROM order_items WHERE order_items.order_id = $1',
  },
  {
    name: 'set_updated_at',
    kind: 'function',
    signature: '',
    definition: 'BEGIN NEW.updated_at := now(); RETURN NEW; END',
  },
  {
    name: 'refresh_monthly_sales',
    kind: 'procedure',
    signature: '',
    definition: 'REFRESH MATERIALIZED VIEW monthly_sales',
  },
];

/** Postgres enum types (shown under `type`). */
export const SHOP_ENUMS: { name: string; values: string[] }[] = [
  { name: 'order_status', values: ORDER_STATUS },
  { name: 'payment_method', values: PAYMENT_METHOD },
  { name: 'product_status', values: ['draft', 'active', 'archived'] },
];

export const SHOP_SEQUENCES = ['invoice_number_seq'];
