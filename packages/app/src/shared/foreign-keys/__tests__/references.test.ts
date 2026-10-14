import type {
  FilterCondition,
  FilterGroup,
  ForeignKeyDef,
  ObjectRef,
  TableStructure,
} from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  REFERENCE_ROW_LIMIT,
  referenceFilter,
  resolveReferences,
  rowReference,
  type ResolvedReference,
} from '../references';

// Rows that reference a row (database 1.x §3.1, §3.4, review focus 5): each referencedBy entry resolved through the
// referencing table's own foreign key, and the filters that find the rows pointing at the selected rows.

const ref = (database: string | null, schema: string | null, name: string): ObjectRef => ({
  connectionId: 'c1',
  database,
  schema,
  name,
  kind: 'table',
});

const fk = (patch: Partial<ForeignKeyDef>): ForeignKeyDef => ({
  name: 'fk',
  columns: ['customer_id'],
  referencedSchema: null,
  referencedTable: 'customers',
  referencedColumns: ['id'],
  onUpdate: 'noAction',
  onDelete: 'noAction',
  ...patch,
});

const structure = (
  at: ObjectRef,
  patch: Partial<Pick<TableStructure, 'foreignKeys' | 'referencedBy' | 'primaryKey'>> = {},
): TableStructure => ({
  ref: at,
  columns: [],
  primaryKey: ['id'],
  indexes: [],
  foreignKeys: [],
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
  ...patch,
});

const key = (r: ObjectRef) => `${r.database}.${r.schema}.${r.name}`;

/** loadStructure over a fixed set of tables; anything else fails like a dropped table. */
function loader(...tables: TableStructure[]) {
  const byRef = new Map(tables.map((t) => [key(t.ref), t]));
  return vi.fn((r: ObjectRef) => {
    const found = byRef.get(key(r));
    return found ? Promise.resolve(found) : Promise.reject(new Error(`no table ${r.name}`));
  });
}

describe('resolveReferences', () => {
  it('resolves each entry through the referencing table’s key with the same constraint name (Postgres)', async () => {
    const customers = ref('shop', 'crm', 'customers');
    const orders = ref('shop', 'sales', 'orders');
    const loadStructure = loader(
      structure(orders, {
        foreignKeys: [
          fk({ name: 'orders_billed_to_fkey', columns: ['billed_to'], referencedSchema: 'crm' }),
          fk({ name: 'orders_customer_id_fkey', columns: ['customer_id'], referencedSchema: 'crm' }),
        ],
      }),
    );
    const resolved = await resolveReferences({
      from: customers,
      structure: structure(customers, {
        referencedBy: [
          { schema: 'sales', table: 'orders', name: 'orders_customer_id_fkey', columns: ['customer_id'] },
          { schema: 'sales', table: 'orders', name: 'orders_billed_to_fkey', columns: ['billed_to'] },
        ],
      }),
      schemas: true,
      loadStructure,
    });
    expect(resolved).toEqual([
      {
        table: orders,
        constraint: 'orders_customer_id_fkey',
        columns: ['customer_id'],
        referencedColumns: ['id'],
      },
      {
        table: orders,
        constraint: 'orders_billed_to_fkey',
        columns: ['billed_to'],
        referencedColumns: ['id'],
      },
    ]);
    // One table, read once.
    expect(loadStructure).toHaveBeenCalledTimes(1);
  });

  it('finds a referencing table in another MySQL database', async () => {
    const customers = ref('shop', null, 'customers');
    const invoices = ref('crm', null, 'invoices');
    const resolved = await resolveReferences({
      from: customers,
      structure: structure(customers, {
        referencedBy: [{ schema: 'crm', table: 'invoices', name: 'fk_inv', columns: ['customer'] }],
      }),
      schemas: false,
      loadStructure: loader(
        structure(invoices, {
          foreignKeys: [fk({ name: 'fk_inv', columns: ['customer'], referencedSchema: 'shop' })],
        }),
      ),
    });
    expect(resolved).toEqual([
      { table: invoices, constraint: 'fk_inv', columns: ['customer'], referencedColumns: ['id'] },
    ]);
  });

  it('a self-reference resolves to the same table', async () => {
    const employees = ref('main', null, 'employees');
    const self = structure(employees, {
      foreignKeys: [fk({ name: 'fk_manager', columns: ['manager_id'], referencedTable: 'employees' })],
      referencedBy: [{ schema: null, table: 'employees', name: 'fk_manager', columns: ['manager_id'] }],
    });
    const resolved = await resolveReferences({
      from: employees,
      structure: self,
      schemas: false,
      loadStructure: loader(self),
    });
    expect(resolved).toEqual([
      { table: employees, constraint: 'fk_manager', columns: ['manager_id'], referencedColumns: ['id'] },
    ]);
  });

  it('an SQLite key declared without columns points at the primary key', async () => {
    const countries = ref('main', null, 'countries');
    const cities = ref('main', null, 'cities');
    const resolved = await resolveReferences({
      from: countries,
      structure: structure(countries, {
        primaryKey: ['code'],
        referencedBy: [{ schema: null, table: 'cities', name: 'fk_cities_0', columns: ['country'] }],
      }),
      schemas: false,
      loadStructure: loader(
        structure(cities, {
          foreignKeys: [
            fk({
              name: 'fk_cities_0',
              columns: ['country'],
              referencedTable: 'countries',
              referencedColumns: [''],
            }),
          ],
        }),
      ),
    });
    expect(resolved[0]?.referencedColumns).toEqual(['code']);
  });

  it('leaves out entries whose table fails to load or has no such key', async () => {
    const customers = ref('main', null, 'customers');
    const orders = ref('main', null, 'orders');
    const resolved = await resolveReferences({
      from: customers,
      structure: structure(customers, {
        referencedBy: [
          { schema: null, table: 'gone', name: 'fk_gone', columns: ['customer_id'] },
          { schema: null, table: 'orders', name: 'fk_renamed', columns: ['customer_id'] },
          { schema: null, table: 'orders', name: 'fk_orders', columns: ['customer_id'] },
        ],
      }),
      schemas: false,
      loadStructure: loader(structure(orders, { foreignKeys: [fk({ name: 'fk_orders' })] })),
    });
    expect(resolved.map((r) => r.constraint)).toEqual(['fk_orders']);
  });
});

const single: ResolvedReference = {
  table: ref('main', null, 'orders'),
  constraint: 'fk_orders',
  columns: ['customer_id'],
  referencedColumns: ['id'],
};
const composite: ResolvedReference = {
  table: ref('main', null, 'shipments'),
  constraint: 'fk_ship',
  columns: ['order_id', 'order_region'],
  referencedColumns: ['id', 'region'],
};

const conditions = (group: FilterGroup) => group.items.map((item) => item as FilterCondition);
const filtersOf = (result: ReturnType<typeof referenceFilter>): FilterGroup => {
  if (!('filters' in result)) throw new Error(`blocked: ${result.blocked}`);
  return result.filters;
};

describe('referenceFilter', () => {
  it('one row: eq on each referencing column', () => {
    const one = filtersOf(referenceFilter(composite, [{ id: 7, region: 'eu', name: 'x' }], false));
    expect(one).toMatchObject({ type: 'group', op: 'and', enabled: true });
    expect(conditions(one)).toEqual([
      expect.objectContaining({ column: 'order_id', operator: 'eq', value: 7, enabled: true }),
      expect.objectContaining({ column: 'order_region', operator: 'eq', value: 'eu', enabled: true }),
    ]);
  });

  it('several rows of a single-column key: in, with duplicates collapsed', () => {
    const many = filtersOf(referenceFilter(single, [{ id: 1 }, { id: 2 }, { id: 1 }, { id: 3 }], false));
    expect(conditions(many)).toEqual([
      expect.objectContaining({ column: 'customer_id', operator: 'in', value: [1, 2, 3] }),
    ]);
  });

  it('several rows of a composite key: an OR of AND groups, duplicates collapsed', () => {
    const many = filtersOf(
      referenceFilter(
        composite,
        [
          { id: 7, region: 'eu' },
          { id: 8, region: 'us' },
          { id: 7, region: 'eu' },
        ],
        false,
      ),
    );
    expect(many.op).toBe('or');
    expect(many.items).toEqual([
      expect.objectContaining({
        type: 'group',
        op: 'and',
        items: [
          expect.objectContaining({ column: 'order_id', operator: 'eq', value: 7 }),
          expect.objectContaining({ column: 'order_region', operator: 'eq', value: 'eu' }),
        ],
      }),
      expect.objectContaining({
        type: 'group',
        op: 'and',
        items: [
          expect.objectContaining({ column: 'order_id', operator: 'eq', value: 8 }),
          expect.objectContaining({ column: 'order_region', operator: 'eq', value: 'us' }),
        ],
      }),
    ]);
  });

  it('never builds raw SQL conditions', () => {
    const walk = (group: FilterGroup): string[] =>
      group.items.flatMap((item) => (item.type === 'group' ? walk(item) : [item.operator]));
    const ops = walk(
      filtersOf(
        referenceFilter(
          composite,
          [
            { id: 1, region: 'a' },
            { id: 2, region: 'b' },
          ],
          false,
        ),
      ),
    );
    expect(ops.every((op) => op === 'eq')).toBe(true);
  });

  it('is blocked for an inserted row, a NULL referenced value and too many rows', () => {
    expect(referenceFilter(single, [{ id: 1 }], true)).toEqual({ blocked: 'inserted' });
    expect(referenceFilter(single, [{ id: 1 }, { id: null }], false)).toEqual({ blocked: 'null' });
    expect(referenceFilter(composite, [{ id: 1, region: null }], false)).toEqual({ blocked: 'null' });
    const rows = Array.from({ length: REFERENCE_ROW_LIMIT + 1 }, (_, id) => ({ id }));
    expect(referenceFilter(single, rows, false)).toEqual({ blocked: 'tooMany' });
    expect('filters' in referenceFilter(single, rows.slice(0, REFERENCE_ROW_LIMIT), false)).toBe(true);
  });
});

describe('rowReference', () => {
  it('counts exactly with the caller’s signal, and opens through the owner', async () => {
    const count = vi.fn(() => Promise.resolve({ count: 12, exact: true }));
    const open = vi.fn(() => Promise.resolve());
    const filters = filtersOf(referenceFilter(single, [{ id: 42 }], false));
    const reference = rowReference({ table: { count } }, open, single, filters);
    expect(reference).toMatchObject({
      table: single.table,
      constraint: 'fk_orders',
      columns: ['customer_id'],
    });
    const signal = new AbortController().signal;
    await expect(reference.count(signal)).resolves.toBe(12);
    expect(count).toHaveBeenCalledWith({ ref: single.table, filters, mode: 'exact' }, { signal });
    await reference.open();
    expect(open).toHaveBeenCalledWith(single.table, filters);
  });
});
