import {
  suiteError,
  type CellValue,
  type ColumnDef,
  type ForeignKeyDef,
  type ObjectRef,
  type ResultInfo,
  type TableStructure,
} from '@suite/contracts';
import type { GridColumn } from '@suite/grid';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { KEYS_ONLY } from '../display';
import {
  createForeignKeyLookup,
  LOOKUP_TIMEOUT_MS,
  narrowestKey,
  otherKeys,
  type LookupCore,
} from '../lookup';

// The lookup (database 1.x §3.4, review focus 2): one or two table.page reads with the key and display columns
// only, sorted by the key, at most 50 rows, the exact key match first and no duplicate; every result closed on
// success, error, abort and timeout.

type PageParams = Parameters<LookupCore['table']['page']>[0];

interface PageCall {
  params: PageParams;
  signal: AbortSignal | undefined;
  resolve(rows: CellValue[][]): void;
  reject(error: Error): void;
}

/** A core whose pages answer when the test says, rejecting CANCELLED on abort like the RPC client. */
function fakeCore() {
  const calls: PageCall[] = [];
  const open = new Set<string>();
  let next = 0;
  const core: LookupCore = {
    table: {
      page: (params, options) =>
        new Promise((resolve, reject) => {
          const resultId = `r${++next}`;
          const signal = options?.signal;
          let settled = false;
          signal?.addEventListener('abort', () => {
            if (settled) return;
            settled = true;
            reject(suiteError('CANCELLED', 'Cancelled'));
          });
          calls.push({
            params,
            signal,
            resolve: (rows) => {
              if (settled) return;
              settled = true;
              open.add(resultId);
              resolve({ result: { resultId } as ResultInfo, sql: '', rows });
            },
            reject: (error) => {
              if (settled) return;
              settled = true;
              reject(error);
            },
          });
        }),
    },
    results: {
      close: vi.fn(({ resultIds }: { resultIds: string[] }) => {
        for (const id of resultIds) open.delete(id);
        return Promise.resolve(null);
      }),
    },
    uiState: { set: vi.fn(() => Promise.resolve(null)) },
  };
  return { core, calls, open };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const column = (name: string, dataType: string): ColumnDef => ({
  name,
  ordinal: 0,
  dataType,
  baseType: dataType,
  length: null,
  precision: null,
  scale: null,
  nullable: true,
  default: null,
  autoIncrement: false,
  identity: null,
  generated: null,
  comment: null,
  collation: null,
  enumValues: null,
  isPrimaryKey: false,
  foreignKey: null,
});

const ref = (name: string): ObjectRef => ({
  connectionId: 'c1',
  database: 'shop',
  schema: 'public',
  name,
  kind: 'table',
});

const structure = (
  name: string,
  columns: ColumnDef[],
  foreignKeys: ForeignKeyDef[] = [],
): TableStructure => ({
  ref: ref(name),
  columns,
  primaryKey: null,
  indexes: [],
  foreignKeys,
  referencedBy: [],
  checks: [],
  uniques: [],
  triggers: [],
  comment: null,
  info: {},
  definition: null,
});

const fk = (patch: Partial<ForeignKeyDef> = {}): ForeignKeyDef => ({
  name: 'orders_customer_id_fkey',
  columns: ['customer_id'],
  referencedSchema: null,
  referencedTable: 'customers',
  referencedColumns: ['id'],
  onUpdate: 'noAction',
  onDelete: 'noAction',
  ...patch,
});

const gridColumn = (key: string, kind: GridColumn['kind'], name = key): GridColumn => ({
  key,
  name,
  typeName: kind,
  kind,
  nullable: true,
});

const customers = structure('customers', [
  column('id', 'integer'),
  column('full_name', 'text'),
  column('notes', 'text'),
]);

function lookup(override: string | null = null, target = customers) {
  const fake = fakeCore();
  const created = createForeignKeyLookup(fake.core, {
    foreignKey: fk(),
    keyColumns: [gridColumn('customer_id', 'number')],
    target,
    targetRef: ref('customers'),
    override,
  });
  return { ...fake, lookup: created };
}

const SORT = [{ column: 'id', direction: 'asc' }];

afterEach(() => {
  vi.useRealTimers();
});

describe('createForeignKeyLookup', () => {
  it('describes the referenced table and this row’s key columns', () => {
    const { lookup: l } = lookup();
    expect(l.target).toEqual(ref('customers'));
    expect(l.columns).toEqual(['customer_id']);
    expect(l.displayColumns).toEqual(['full_name', 'notes']);
    expect(l.displayColumn()).toBe('full_name');
  });

  it('a key search reads the exact key and the display column, then merges them exact-first', async () => {
    const { lookup: l, calls } = lookup();
    const search = l.search('42', new AbortController().signal);
    await flush();
    expect(calls.map(({ params: { filters, ...rest } }) => [filters?.op, filters?.items, rest])).toEqual([
      [
        'and',
        [expect.objectContaining({ column: 'id', operator: 'eq', value: 42 })],
        { ref: ref('customers'), sort: SORT, offset: 0, limit: 1, columns: ['id', 'full_name'] },
      ],
      [
        'and',
        [expect.objectContaining({ column: 'full_name', operator: 'contains', value: '42' })],
        { ref: ref('customers'), sort: SORT, offset: 0, limit: 50, columns: ['id', 'full_name'] },
      ],
    ]);
    calls[1]!.resolve([
      [7, 'Room 42'],
      [42, 'Ada Lovelace'],
    ]);
    calls[0]!.resolve([[42, 'Ada Lovelace']]);
    expect(await search).toEqual([
      { values: { customer_id: 42 }, label: 'Ada Lovelace' },
      { values: { customer_id: 7 }, label: 'Room 42' },
    ]);
  });

  it('text that is not a key on an integer key only searches the display column', async () => {
    const { lookup: l, calls } = lookup();
    const search = l.search('ada', new AbortController().signal);
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.params.filters?.items).toEqual([
      expect.objectContaining({ column: 'full_name', operator: 'contains', value: 'ada' }),
    ]);
    calls[0]!.resolve([[42, null]]);
    expect(await search).toEqual([{ values: { customer_id: 42 }, label: null }]);
  });

  it('empty text lists the first 50 rows in key order', async () => {
    const { lookup: l, calls } = lookup();
    const search = l.search('  ', new AbortController().signal);
    await flush();
    expect(calls.map((c) => c.params)).toEqual([
      {
        ref: ref('customers'),
        filters: null,
        sort: SORT,
        offset: 0,
        limit: 50,
        columns: ['id', 'full_name'],
      },
    ]);
    calls[0]!.resolve([[1, 'A']]);
    await search;
  });

  it('without a display column, only the key is searched', async () => {
    const { lookup: l, calls } = lookup(KEYS_ONLY);
    expect(l.displayColumn()).toBeNull();
    const byKey = l.search('42', new AbortController().signal);
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.params).toMatchObject({ limit: 1, columns: ['id'] });
    calls[0]!.resolve([[42]]);
    expect(await byKey).toEqual([{ values: { customer_id: 42 }, label: null }]);
    expect(await l.search('ada', new AbortController().signal)).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('caps the merged list at 50', async () => {
    const { lookup: l, calls } = lookup();
    const search = l.search('5', new AbortController().signal);
    await flush();
    calls[0]!.resolve([[5, 'five']]);
    calls[1]!.resolve(Array.from({ length: 50 }, (_, i) => [100 + i, `x5 ${i}`]));
    const options = await search;
    expect(options).toHaveLength(50);
    expect(options[0]).toEqual({ values: { customer_id: 5 }, label: 'five' });
  });

  it('keys a composite key’s values by this row’s column keys', async () => {
    const fake = fakeCore();
    const lines = createForeignKeyLookup(fake.core, {
      foreignKey: fk({
        columns: ['order_id', 'region'],
        referencedTable: 'orders',
        referencedColumns: ['id', 'region'],
      }),
      keyColumns: [gridColumn('order_id', 'number'), gridColumn('region#2', 'text', 'region')],
      target: structure('orders', [
        column('id', 'integer'),
        column('region', 'text'),
        column('title', 'text'),
      ]),
      targetRef: ref('orders'),
      override: null,
    });
    expect(lines.columns).toEqual(['order_id', 'region#2']);
    // A composite key has no exact read: only the display column is searched.
    const search = lines.search('eu', new AbortController().signal);
    await flush();
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]!.params).toMatchObject({
      sort: [
        { column: 'id', direction: 'asc' },
        { column: 'region', direction: 'asc' },
      ],
      columns: ['id', 'region', 'title'],
    });
    fake.calls[0]!.resolve([[7, 'eu', 'Order seven']]);
    expect(await search).toEqual([{ values: { order_id: 7, 'region#2': 'eu' }, label: 'Order seven' }]);
  });

  it('a text key gets an exact read too', async () => {
    const fake = fakeCore();
    const countries = createForeignKeyLookup(fake.core, {
      foreignKey: fk({
        columns: ['country_code'],
        referencedTable: 'countries',
        referencedColumns: ['code'],
      }),
      keyColumns: [gridColumn('country_code', 'text')],
      target: structure('countries', [column('code', 'char(2)'), column('name', 'text')]),
      targetRef: ref('countries'),
      override: null,
    });
    void countries.search('NZ', new AbortController().signal);
    await flush();
    expect(fake.calls.map((c) => c.params.limit)).toEqual([1, 50]);
    expect(fake.calls[0]!.params.filters?.items).toEqual([
      expect.objectContaining({ column: 'code', operator: 'eq', value: 'NZ' }),
    ]);
  });
});

describe('closing every result', () => {
  it('on success', async () => {
    const { lookup: l, calls, open } = lookup();
    const search = l.search('42', new AbortController().signal);
    await flush();
    calls[0]!.resolve([[42, 'Ada']]);
    calls[1]!.resolve([[42, 'Ada']]);
    await search;
    await flush();
    expect(open.size).toBe(0);
  });

  it('when one read fails: the search rejects with its error and the other result is still closed', async () => {
    const { lookup: l, calls, open } = lookup();
    const search = l.search('42', new AbortController().signal);
    await flush();
    calls[0]!.resolve([[42, 'Ada']]);
    calls[1]!.reject(suiteError('QUERY_ERROR', 'permission denied for table customers'));
    await expect(search).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    await flush();
    expect(open.size).toBe(0);
  });

  it('when the caller aborts', async () => {
    const { lookup: l, calls, open } = lookup();
    const controller = new AbortController();
    const search = l.search('42', controller.signal);
    await flush();
    calls[0]!.resolve([[42, 'Ada']]);
    controller.abort();
    calls[1]!.resolve([[42, 'Ada']]);
    await expect(search).rejects.toMatchObject({ code: 'CANCELLED' });
    await flush();
    expect(open.size).toBe(0);
    expect(calls.every((c) => c.signal?.aborted)).toBe(true);
  });

  it('an already aborted signal reads nothing', async () => {
    const { lookup: l, calls } = lookup();
    const controller = new AbortController();
    controller.abort();
    await expect(l.search('42', controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(calls).toHaveLength(0);
  });

  it('on timeout: TIMEOUT, the reads aborted, nothing left open', async () => {
    vi.useFakeTimers();
    const { lookup: l, calls, open } = lookup();
    const search = l.search('42', new AbortController().signal);
    const outcome = search.catch((error: unknown) => error);
    await flush();
    calls[0]!.resolve([[42, 'Ada']]);
    await vi.advanceTimersByTimeAsync(LOOKUP_TIMEOUT_MS);
    expect(await outcome).toMatchObject({ code: 'TIMEOUT' });
    expect(calls[1]!.signal?.aborted).toBe(true);
    expect(open.size).toBe(0);
  });
});

describe('the display column', () => {
  it('setDisplayColumn changes the searched column and saves the choice', async () => {
    const { lookup: l, calls, core } = lookup();
    l.setDisplayColumn('notes');
    expect(l.displayColumn()).toBe('notes');
    expect(core.uiState.set).toHaveBeenCalledWith({
      key: 'tableBrowser.fkDisplay:c1:shop.public.customers',
      value: 'notes',
    });
    void l.search('ada', new AbortController().signal);
    await flush();
    expect(calls[0]!.params).toMatchObject({ columns: ['id', 'notes'] });
  });

  it('Keys only (null) is saved as a choice of its own', () => {
    const { lookup: l, core } = lookup();
    l.setDisplayColumn(null);
    expect(l.displayColumn()).toBeNull();
    expect(core.uiState.set).toHaveBeenCalledWith({
      key: 'tableBrowser.fkDisplay:c1:shop.public.customers',
      value: KEYS_ONLY,
    });
  });

  it('a column that isn’t a choice is ignored', () => {
    const { lookup: l, core } = lookup();
    l.setDisplayColumn('id');
    expect(l.displayColumn()).toBe('full_name');
    expect(core.uiState.set).not.toHaveBeenCalled();
  });

  it('starts from the saved choice', () => {
    expect(lookup('notes').lookup.displayColumn()).toBe('notes');
  });
});

describe('narrowestKey', () => {
  const wide = fk({
    name: 'fk_wide',
    columns: ['customer_id', 'region'],
    referencedColumns: ['id', 'region'],
  });
  const narrow = fk({ name: 'fk_narrow' });
  const another = fk({ name: 'fk_another', referencedTable: 'people' });

  it('takes the key with the fewest columns, then the first constraint name, and lists the others', () => {
    expect(narrowestKey({ foreignKeys: [wide, narrow, another] }, 'customer_id')).toEqual({
      key: another,
      others: [narrow, wide],
    });
    expect(narrowestKey({ foreignKeys: [wide, narrow] }, 'region')).toEqual({ key: wide, others: [] });
  });

  it('null for a column in no key', () => {
    expect(narrowestKey({ foreignKeys: [wide] }, 'email')).toBeNull();
  });
});

describe('otherKeys', () => {
  it('reads the other keys the owner gave the lookup, and none otherwise', () => {
    const fake = fakeCore();
    const input = {
      foreignKey: fk(),
      keyColumns: [gridColumn('customer_id', 'number')],
      target: customers,
      targetRef: ref('customers'),
      override: null,
    };
    const told = createForeignKeyLookup(fake.core, { ...input, otherKeys: () => ['fk_billed'] });
    expect(otherKeys(told, 'customer_id')).toEqual(['fk_billed']);
    expect(otherKeys(createForeignKeyLookup(fake.core, input), 'customer_id')).toEqual([]);
  });
});
