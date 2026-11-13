import {
  completionStatus,
  CompletionContext,
  startCompletion,
  type Completion,
  type CompletionResult,
} from '@codemirror/autocomplete';
import type { CompletionSchema } from '@suite/contracts';
import type { SqlDialect } from '@suite/sql-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { sqlCompletionSource } from '../cm/completion/source';
import { matchTier } from '../cm/completion/ranking';
import type { SchemaProvider } from '../types';
import { mountEditor, SETTINGS } from './helpers';

afterEach(() => {
  document.body.innerHTML = '';
});

const SCHEMA: CompletionSchema = {
  defaultSchema: 'public',
  schemas: ['public', 'analytics'],
  tables: [
    { schema: 'public', name: 'orders', kind: 'table', columns: null },
    { schema: 'public', name: 'customers', kind: 'table', columns: null },
    { schema: 'public', name: 'OrderItems', kind: 'table', columns: null },
    { schema: 'public', name: 'user', kind: 'table', columns: null },
    { schema: 'analytics', name: 'daily_sales', kind: 'view', columns: [{ name: 'day', dataType: 'date' }] },
  ],
  functions: [{ schema: 'public', name: 'order_total', signature: '(bigint)' }],
  truncated: false,
};

const COLUMNS: Record<string, { name: string; dataType: string }[]> = {
  orders: [
    { name: 'id', dataType: 'bigint' },
    { name: 'customer_id', dataType: 'bigint' },
    { name: 'total', dataType: 'numeric' },
    { name: 'createdAt', dataType: 'timestamp' },
  ],
  customers: [
    { name: 'id', dataType: 'bigint' },
    { name: 'name', dataType: 'text' },
    { name: 'order', dataType: 'int' },
  ],
  OrderItems: [{ name: 'qty', dataType: 'int' }],
  user: [{ name: 'id', dataType: 'int' }],
};

function provider(schema = SCHEMA): SchemaProvider & { columnsSpy: ReturnType<typeof vi.fn> } {
  const columnsSpy = vi.fn((_schema: string | null, table: string) => Promise.resolve(COLUMNS[table] ?? []));
  return { load: () => Promise.resolve(schema), columns: columnsSpy, columnsSpy };
}

/** Runs the completion source with the cursor at `|`. */
async function complete(
  sql: string,
  options: { dialect?: SqlDialect; schemaProvider?: SchemaProvider; explicit?: boolean } = {},
): Promise<CompletionResult | null> {
  const offset = sql.indexOf('|');
  const { view } = await mountEditor({
    modelValue: sql.replace('|', ''),
    dialect: options.dialect ?? 'postgres',
    schemaProvider: options.schemaProvider ?? provider(),
  });
  view.dispatch({ selection: { anchor: offset } });
  const context = new CompletionContext(view.state, offset, options.explicit ?? true, view);
  return sqlCompletionSource(context);
}

const labels = (result: CompletionResult | null): string[] =>
  result?.options.map((option) => option.label) ?? [];
const applied = (result: CompletionResult | null, label: string): string | undefined => {
  const option: Completion | undefined = result?.options.find((o) => o.label === label);
  return typeof option?.apply === 'string' ? option.apply : option?.label;
};

describe('completion sources', () => {
  it('offers dialect keywords', async () => {
    expect(labels(await complete('SEL|'))).toContain('SELECT');
    expect(labels(await complete('SELECT 1 RETUR|', { dialect: 'postgres' }))).toContain('RETURNING');
    expect(
      labels(await complete('SHOW CREATE TABLE x; SELECT STRAIGHT_JO|', { dialect: 'mysql' })),
    ).toContain('STRAIGHT_JOIN');
  });

  it('offers schemas, tables (qualified when not in the default schema) and functions', async () => {
    const result = await complete('SELECT * FROM |');
    expect(labels(result)).toEqual(expect.arrayContaining(['orders', 'customers', 'public', 'analytics']));
    expect(applied(result, 'daily_sales')).toBe('analytics.daily_sales');
    expect(applied(result, 'orders')).toBe('orders');
    expect(labels(await complete('SELECT order_t|'))).toContain('order_total');
  });

  // WP 3.6 final review: a built-in (no schema) whose name is a reserved word inserts bare, not as `left`(…),
  // which MySQL would read as a stored function.
  it('inserts built-in functions by their bare name, even reserved words', async () => {
    const schema: CompletionSchema = {
      ...SCHEMA,
      defaultSchema: 'shop',
      schemas: ['shop'],
      tables: [],
      functions: [{ schema: null, name: 'left', signature: null }],
    };
    const result = await complete('SELECT lef|', { dialect: 'mysql', schemaProvider: provider(schema) });
    expect(applied(result, 'left')).toBe('left');
  });

  it('offers the tables of a schema after "schema."', async () => {
    const result = await complete('SELECT * FROM analytics.|');
    expect(labels(result)).toEqual(['daily_sales']);
    expect(applied(result, 'daily_sales')).toBe('daily_sales');
  });

  it('loads columns on demand and uses columns already in the schema', async () => {
    const schemaProvider = provider();
    const result = await complete('SELECT d.| FROM analytics.daily_sales d', { schemaProvider });
    expect(labels(result)).toEqual(['day']);
    expect(schemaProvider.columnsSpy).not.toHaveBeenCalled();
    await complete('SELECT o.| FROM orders o', { schemaProvider });
    expect(schemaProvider.columnsSpy).toHaveBeenCalledWith('public', 'orders');
  });

  it('offers the aliased table\'s columns after "alias." (acceptance criterion 2)', async () => {
    const result = await complete('SELECT o.| FROM orders o JOIN customers c ON c.id = o.customer_id');
    expect(labels(result).sort()).toEqual(['createdAt', 'customer_id', 'id', 'total']);
    expect(result?.from).toBe('SELECT o.'.length);
  });

  it("ranks the sources' columns first in WHERE (acceptance criterion 2)", async () => {
    const result = await complete('SELECT * FROM orders o JOIN customers c ON c.id = o.customer_id WHERE |');
    const columns = ['id', 'customer_id', 'total', 'createdAt', 'name', 'order'];
    expect(labels(result).slice(0, columns.length).sort()).toEqual([...columns].sort());
  });

  it.each([
    'SELECT |, x FROM orders',
    'SELECT * FROM orders o JOIN customers c ON |',
    'SELECT * FROM orders GROUP BY |',
    'SELECT * FROM orders ORDER BY |',
  ])('ranks source columns first in %s', async (sql) => {
    const result = await complete(sql);
    expect(result?.options[0]?.type).toBe('property');
  });

  it('ranks exact prefix, then word boundary, then fuzzy', async () => {
    const schema: CompletionSchema = {
      ...SCHEMA,
      tables: ['xcust_y', 'order_customers', 'customers_archive', 'cxuxsxt'].map((name) => ({
        schema: 'public',
        name,
        kind: 'table' as const,
        columns: [],
      })),
    };
    const result = await complete('SELECT * FROM cust|', { schemaProvider: provider(schema) });
    expect(labels(result).filter((label) => label !== 'CURRENT_USER' && /x|cust/i.test(label))).toEqual([
      'customers_archive',
      'order_customers',
      'xcust_y',
      'cxuxsxt',
    ]);
  });

  it('inserts mixed-case and reserved names quoted on Postgres (acceptance criterion 3)', async () => {
    const result = await complete('SELECT * FROM |');
    expect(applied(result, 'OrderItems')).toBe('"OrderItems"');
    expect(applied(result, 'user')).toBe('"user"');
    const columns = await complete('SELECT o.| FROM orders o');
    expect(applied(columns, 'createdAt')).toBe('"createdAt"');
    expect(applied(columns, 'total')).toBe('total');
    const reserved = await complete('SELECT c.| FROM customers c');
    expect(applied(reserved, 'order')).toBe('"order"');
  });

  it('inserts backtick-quoted names on MySQL only where needed (acceptance criterion 3)', async () => {
    const result = await complete('SELECT * FROM |', { dialect: 'mysql' });
    expect(applied(result, 'OrderItems')).toBe('OrderItems');
    expect(applied(result, 'user')).toBe('user'); // a keyword, but not reserved on MySQL
    const columns = await complete('SELECT c.| FROM customers c', { dialect: 'mysql' });
    expect(applied(columns, 'order')).toBe('`order`');
  });

  it('completes inside an opened quote, closing it', async () => {
    const result = await complete('SELECT * FROM "Ord|');
    expect(labels(result)).toContain('OrderItems');
    expect(applied(result, 'OrderItems')).toBe('"OrderItems"');
    expect(result?.from).toBe('SELECT * FROM '.length);
  });

  it('stays quiet when not asked and nothing is typed', async () => {
    expect(await complete('SELECT |', { explicit: false })).toBeNull();
  });

  it('works without a schema provider (keywords only)', async () => {
    const { view } = await mountEditor({ modelValue: 'SEL' });
    const result = await sqlCompletionSource(new CompletionContext(view.state, 3, true, view));
    expect(labels(result)).toContain('SELECT');
  });

  it('is off when settings.autocomplete is false', async () => {
    const off = await mountEditor({ modelValue: 'SEL', settings: { ...SETTINGS, autocomplete: false } });
    expect(startCompletion(off.view)).toBe(false);
    const on = await mountEditor({ modelValue: 'SEL' });
    expect(startCompletion(on.view)).toBe(true);
  });

  // Mod+Enter right after typing opens the values dialog while the list is still on its way: it must not open later
  // over an editor nobody is in, and cover it when the dialog gives the focus back.
  it('drops a pending completion when the editor loses the focus', async () => {
    const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
    const shown = await mountEditor({ modelValue: 'SEL' });
    startCompletion(shown.view);
    await settle();
    expect(completionStatus(shown.view.state)).toBe('active');

    const left = await mountEditor({ modelValue: 'SEL' });
    startCompletion(left.view);
    expect(completionStatus(left.view.state)).toBe('pending');
    left.view.contentDOM.dispatchEvent(new FocusEvent('blur'));
    await settle();
    expect(completionStatus(left.view.state)).toBeNull();
    expect(document.querySelector('.cm-tooltip-autocomplete')?.closest('.cm-editor')).not.toBe(left.view.dom);
  });
});

describe('ranking', () => {
  it('sorts matches into tiers', () => {
    expect(matchTier('customers', 'cust')).toBe(3);
    expect(matchTier('Customers', 'cust')).toBe(3);
    expect(matchTier('order_customers', 'cust')).toBe(2);
    expect(matchTier('orderCustomers', 'cust')).toBe(2);
    expect(matchTier('xcust_y', 'cust')).toBe(1);
    expect(matchTier('cxuxsxt', 'cust')).toBe(1);
    expect(matchTier('orders', 'cust')).toBeNull();
    expect(matchTier('anything', '')).toBe(3);
  });
});
