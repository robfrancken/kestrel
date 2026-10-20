import type { CompletionSchema } from '@suite/contracts';

import type { SchemaProvider } from '../src/types';

// A fake SchemaProvider for the demo, shaped like the mock core's `shop` schema (WP 0.2): sql-editor may not depend
// on @suite/mock-core (tools/eslint-plugin policy), so the demo carries its own small copy.

type Column = { name: string; dataType: string };

const COLUMNS: Record<string, Column[]> = {
  customers: [
    { name: 'id', dataType: 'bigint' },
    { name: 'email', dataType: 'text' },
    { name: 'full_name', dataType: 'text' },
    { name: 'created_at', dataType: 'timestamptz' },
  ],
  orders: [
    { name: 'id', dataType: 'bigint' },
    { name: 'customer_id', dataType: 'bigint' },
    { name: 'status', dataType: 'order_status' },
    { name: 'total', dataType: 'numeric(12,2)' },
    { name: 'placedAt', dataType: 'timestamptz' },
  ],
  order_items: [
    { name: 'order_id', dataType: 'bigint' },
    { name: 'product_id', dataType: 'bigint' },
    { name: 'quantity', dataType: 'integer' },
    { name: 'unit_price', dataType: 'numeric(12,2)' },
  ],
  products: [
    { name: 'id', dataType: 'bigint' },
    { name: 'sku', dataType: 'text' },
    { name: 'name', dataType: 'text' },
    { name: 'order', dataType: 'integer' },
  ],
  OrderNotes: [
    { name: 'order_id', dataType: 'bigint' },
    { name: 'Body', dataType: 'text' },
  ],
  user: [
    { name: 'id', dataType: 'bigint' },
    { name: 'login', dataType: 'text' },
  ],
};

const SCHEMA: CompletionSchema = {
  defaultSchema: 'public',
  schemas: ['public', 'analytics'],
  tables: [
    ...Object.keys(COLUMNS).map((name) => ({
      schema: 'public',
      name,
      kind: 'table' as const,
      columns: null,
    })),
    {
      schema: 'analytics',
      name: 'daily_sales',
      kind: 'materializedView' as const,
      columns: [
        { name: 'day', dataType: 'date' },
        { name: 'revenue', dataType: 'numeric' },
      ],
    },
  ],
  functions: [
    { schema: 'public', name: 'order_total', signature: '(order_id bigint)' },
    { schema: 'analytics', name: 'refresh_sales', signature: '()' },
  ],
  truncated: false,
};

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const demoSchemaProvider: SchemaProvider = {
  async load() {
    await delay(20);
    return SCHEMA;
  },
  async columns(_schema, table) {
    await delay(30);
    return COLUMNS[table] ?? [];
  },
};

export const SAMPLE = `-- Mod+Enter runs the statement at the cursor (or the selection), Mod+Shift+Enter runs everything.
SELECT o.id, o.total, c.email
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
 WHERE o.status = 'paid'
 ORDER BY o."placedAt" DESC;

SELECT p.sku, sum(oi.quantity) AS sold
  FROM order_items oi
  JOIN products p ON p.id = oi.product_id
 GROUP BY p.sku;

UPDATE orders SET status = 'shipped' WHERE id = 42;
`;

/** A table's DDL on two sides (?diff=1): a changed column, a dropped one, and a long unchanged run between them. */
const COLUMNS_UNCHANGED = Array.from({ length: 12 }, (_, i) => `  note_${i} text,`).join('\n');
export const DIFF_LEFT = `CREATE TABLE public.orders (
  id bigint NOT NULL,
  total numeric(12, 2) NOT NULL,
${COLUMNS_UNCHANGED}
  placed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT orders_pkey PRIMARY KEY (id)
);`;
export const DIFF_RIGHT = `CREATE TABLE public.orders (
  id integer NOT NULL,
  total numeric(12, 2) NOT NULL,
${COLUMNS_UNCHANGED}
  placed_at timestamptz NOT NULL DEFAULT now(),
  legacy_code varchar(10),
  CONSTRAINT orders_pkey PRIMARY KEY (id)
);`;

/** About `bytes` of SQL: many short statements, the shape of a large migration script. */
export function largeScript(bytes = 5 * 1024 * 1024): string {
  const parts: string[] = [];
  let size = 0;
  for (let i = 0; size < bytes; i++) {
    const statement =
      i % 3 === 0
        ? `INSERT INTO orders (id, customer_id, status, total) VALUES (${i}, ${i % 977}, 'paid', ${i % 500}.25);\n`
        : i % 3 === 1
          ? `UPDATE customers SET email = 'user${i}@example.com' WHERE id = ${i}; -- row ${i}\n`
          : `SELECT o.id, o.total FROM orders o WHERE o.customer_id = ${i} ORDER BY o.id;\n`;
    parts.push(statement);
    size += statement.length;
  }
  return parts.join('');
}
