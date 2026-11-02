import {
  isSuiteError,
  suiteError,
  type CellValue,
  type FilterCondition,
  type FilterGroup,
  type FilterOperator,
  type ObjectRef,
  type TableChange,
  type TableStructure,
} from '@suite/contracts';
import { afterAll, beforeAll, expect, it } from 'vitest';

import type { DriverSession, IntrospectionStatement, IntrospectOptions } from '../types';
import { column, run, toNumber, type SuiteContext } from './context';

// Groups that exercise schema objects and generated SQL: introspection, DDL round-trip, filters, count, row
// changes and structure operations (spec 02 §7.6).

export function introspectionGroup(ctx: SuiteContext): void {
  let customers: TableStructure;
  let orders: TableStructure;
  beforeAll(async () => {
    customers = await ctx.session.introspector.table(ctx.ref('suite_customers'));
    orders = await ctx.session.introspector.table(ctx.ref('suite_orders'));
  });

  it('lists the fixture tables and views', async () => {
    const nodes = await ctx.session.introspector.objects(ctx.scope());
    const names = nodes.map((n) => `${n.ref.kind}:${n.ref.name}`);
    expect(names).toEqual(
      expect.arrayContaining(['table:suite_customers', 'table:suite_orders', 'view:suite_view']),
    );
  });

  it('lists the test database and default schema', async () => {
    if (ctx.capabilities.multipleDatabases)
      expect(await ctx.session.introspector.databases()).toContain(ctx.databaseName);
    if (ctx.capabilities.schemas && ctx.defaultSchema !== null) {
      const schemas = await ctx.session.introspector.schemas(ctx.ref('x').database);
      expect(schemas.map((s) => s.name)).toContain(ctx.defaultSchema);
    }
  });

  // An engine without unique constraints declares the case, and its fixture creates none (WP 5.5).
  const noUniques = ctx.options.skipCases?.['introspection.uniques'];
  it(
    noUniques === undefined
      ? 'reports the primary key, unique email and comment of suite_customers'
      : `reports the primary key and comment of suite_customers, and no unique constraint (unique email skipped: ${noUniques})`,
    () => {
      expect(customers.primaryKey).toHaveLength(1);
      if (noUniques === undefined) {
        const unique =
          customers.uniques.some((u) => u.columns.length === 1 && u.columns[0] === 'email') ||
          customers.indexes.some((i) => i.unique && i.columns.length === 1 && i.columns[0]?.name === 'email');
        expect(unique).toBe(true);
      } else expect(customers.uniques).toEqual([]);
      expect(customers.comment).toMatch(/\S/);
      expect(customers.columns.find((c) => c.isPrimaryKey)?.name).toBe(customers.primaryKey?.[0]);
    },
  );

  const ordersKey = () => orders.foreignKeys.find((f) => f.referencedTable === 'suite_customers');

  // An engine without foreign keys declares the case, and its fixture creates none (WP 5.5).
  const noForeignKeys = ctx.options.skipCases?.['introspection.foreignKeys'];
  it(
    noForeignKeys === undefined
      ? 'reports the foreign key, composite index and check of suite_orders'
      : `reports the composite index and check of suite_orders, and no foreign key (foreign key skipped: ${noForeignKeys})`,
    () => {
      expect(orders.indexes.some((i) => !i.primary && i.columns.length >= 2)).toBe(true);
      expect(orders.checks.length).toBeGreaterThan(0);
      if (noForeignKeys === undefined) {
        expect(ordersKey()?.columns).toEqual(['customer_id']);
        expect(customers.referencedBy.some((r) => r.table === 'suite_orders')).toBe(true);
      } else {
        expect(orders.foreignKeys).toEqual([]);
        expect(customers.referencedBy).toEqual([]);
      }
    },
  );

  // An engine without cascading foreign keys declares the case, and its fixture's key has no delete action.
  const noCascade = ctx.options.skipCases?.['introspection.foreignKeyCascade'];
  it.skipIf(noForeignKeys !== undefined)(
    noCascade === undefined
      ? "reports suite_orders' foreign key as ON DELETE CASCADE"
      : `reports suite_orders' foreign key with no delete action (ON DELETE CASCADE skipped: ${noCascade})`,
    () => {
      if (noCascade === undefined) expect(ordersKey()?.onDelete).toBe('cascade');
      else expect(['noAction', 'restrict']).toContain(ordersKey()?.onDelete);
    },
  );

  it('reports no key for suite_nokey', async () => {
    const nokey = await ctx.session.introspector.table(ctx.ref('suite_nokey'));
    expect(nokey.primaryKey).toBeNull();
    expect(nokey.uniques).toHaveLength(0);
  });

  it('includes suite_customers in completion data and DDL', async () => {
    const completion = await ctx.session.introspector.completion(ctx.scope());
    expect(completion.tables.map((t) => t.name)).toContain('suite_customers');
    expect(await ctx.session.introspector.ddl(ctx.ref('suite_customers'))).toContain('suite_customers');
  });
}

/**
 * SQL-12: the introspector reports each catalog statement through `opts.onStatement` before the call settles. Calls
 * that must reach the catalog report at least one statement; every report is well formed. Runs only when the driver
 * opts in with `options.introspectionStatements`.
 */
export function introspectionStatementsGroup(ctx: SuiteContext): void {
  const enabled = ctx.options.introspectionStatements === true;
  const calls: [string, boolean, (opts: IntrospectOptions) => Promise<unknown>][] = [
    ['databases', false, (o) => ctx.session.introspector.databases(o)],
    ['schemas', false, (o) => ctx.session.introspector.schemas(ctx.ref('x').database, o)],
    ['objects', true, (o) => ctx.session.introspector.objects(ctx.scope(), undefined, o)],
    ['table', true, (o) => ctx.session.introspector.table(ctx.ref('suite_customers'), o)],
    ['ddl', true, (o) => ctx.session.introspector.ddl(ctx.ref('suite_customers'), o)],
    ['completion', true, (o) => ctx.session.introspector.completion(ctx.scope(), o)],
    ['types', false, (o) => ctx.session.introspector.types(ctx.ref('x').database, o)],
    ['estimateCount', false, (o) => ctx.session.introspector.estimateCount(ctx.ref('suite_big'), o)],
  ];

  for (const [method, required, call] of calls) {
    it.skipIf(!enabled)(`reports the statements ${method}() sends`, async () => {
      const statements: IntrospectionStatement[] = [];
      await call({ onStatement: (s) => statements.push(s) });
      if (required) expect(statements.length).toBeGreaterThan(0);
      for (const s of statements) {
        expect(s.sql).toMatch(/\S/);
        expect(Number.isNaN(Date.parse(s.startedAt))).toBe(false);
        expect(s.durationMs).toBeGreaterThanOrEqual(0);
        expect(s.status).toBe('ok');
        expect(s.error).toBeNull();
        if (s.rowCount !== null) expect(Number.isInteger(s.rowCount) && s.rowCount >= 0).toBe(true);
      }
    });
  }

  it.skipIf(!enabled)('still answers without options', async () => {
    const nodes = await ctx.session.introspector.objects(ctx.scope());
    expect(nodes.map((n) => n.ref.name)).toContain('suite_customers');
  });
}

/** What a DDL copy must preserve. Names of the copy's database and the Info tab may differ. */
const shape = (s: TableStructure) => ({
  columns: s.columns,
  primaryKey: s.primaryKey,
  indexes: [...s.indexes].sort((a, b) => a.name.localeCompare(b.name)),
  foreignKeys: s.foreignKeys,
  checks: s.checks,
  uniques: s.uniques,
  comment: s.comment,
});

export function ddlRoundTripGroup(ctx: SuiteContext): void {
  const copyName = `${ctx.databaseName}_copy`;
  let copy: DriverSession | null = null;
  beforeAll(async () => {
    if (!ctx.admin) throw suiteError('INTERNAL', 'No admin session');
    await ctx.fixture.createDatabase(ctx.admin, copyName);
    copy = await ctx.connect({}, copyName);
  });
  afterAll(async () => {
    await copy?.close();
    if (ctx.admin) await ctx.fixture.dropDatabase(ctx.admin, copyName).catch(() => undefined);
  });

  for (const name of ['suite_customers', 'suite_orders', 'suite_nokey']) {
    it(`recreates ${name} from its DDL with the same structure`, async () => {
      if (!copy) throw suiteError('INTERNAL', 'No copy session');
      const original = await ctx.session.introspector.table(ctx.ref(name));
      await ctx.script(copy, await ctx.session.introspector.ddl(ctx.ref(name)));
      const recreated = await copy.introspector.table(ctx.ref(name, 'table', copyName));
      expect(shape(recreated)).toEqual(shape(original));
    });
  }
}

const filterProbe = (ctx: SuiteContext) =>
  ctx.table(
    'suite_probe_filters',
    [
      column('id', 'integer', false),
      column('name', 'varchar(100)'),
      column('score', 'integer'),
      column('active', 'boolean'),
    ],
    [
      { id: 1, name: 'alpha', score: 10, active: true },
      { id: 2, name: 'Beta', score: 20, active: false },
      { id: 3, name: '50%_off', score: 30, active: true },
      { id: 4, name: '', score: null, active: false },
      { id: 5, name: null, score: 40, active: null },
    ],
  );

const condition = (
  column: string | null,
  operator: FilterOperator,
  value: CellValue | CellValue[] | null = null,
  extra: Partial<FilterCondition> = {},
): FilterCondition => ({
  type: 'condition',
  id: `c-${operator}`,
  enabled: true,
  column,
  operator,
  value,
  ...extra,
});

const group = (op: 'and' | 'or', items: FilterGroup['items'], enabled = true): FilterGroup => ({
  type: 'group',
  id: `g-${op}`,
  enabled,
  op,
  items,
});

async function idsMatching(ctx: SuiteContext, filters: FilterGroup | null): Promise<number[]> {
  const ref = await filterProbe(ctx);
  const sql = await ctx.dialect.select({
    ref,
    columns: ['id'],
    filters,
    sort: [{ column: 'id', direction: 'asc' }],
    limit: 1000,
    offset: 0,
  });
  return (await run(ctx.session, sql)).rows.map((row) => toNumber(row[0]));
}

export function filtersGroup(ctx: SuiteContext): void {
  const cases: [string, FilterCondition, number[]][] = [
    ['eq', condition('name', 'eq', 'alpha'), [1]],
    ['eq NULL is IS NULL', condition('name', 'eq', null), [5]],
    ['neq', condition('name', 'neq', 'alpha'), [2, 3, 4]],
    ['lt', condition('score', 'lt', 20), [1]],
    ['lte', condition('score', 'lte', 20), [1, 2]],
    ['gt', condition('score', 'gt', 30), [5]],
    ['gte', condition('score', 'gte', 30), [3, 5]],
    ['contains, case-insensitive', condition('name', 'contains', 'ET'), [2]],
    ['contains escapes %', condition('name', 'contains', '%'), [3]],
    ['contains escapes _', condition('name', 'contains', '_'), [3]],
    ['notContains', condition('name', 'notContains', 'A'), [3, 4]],
    ['startsWith', condition('name', 'startsWith', 'AL'), [1]],
    ['endsWith', condition('name', 'endsWith', '_OFF'), [3]],
    ['isNull', condition('name', 'isNull'), [5]],
    ['isNotNull', condition('name', 'isNotNull'), [1, 2, 3, 4]],
    ['isEmpty', condition('name', 'isEmpty'), [4]],
    ['isNotEmpty', condition('name', 'isNotEmpty'), [1, 2, 3]],
    ['in', condition('score', 'in', [10, 30]), [1, 3]],
    ['notIn', condition('score', 'notIn', [10, 30]), [2, 5]],
    ['between', condition('score', 'between', [15, 35]), [2, 3]],
    ['isTrue', condition('active', 'isTrue'), [1, 3]],
    ['isFalse', condition('active', 'isFalse'), [2, 4]],
    ['raw SQL', condition(null, 'raw'), [3, 5]],
  ];
  for (const [name, filter, expected] of cases) {
    it(`filters with ${name}`, async () => {
      const item =
        filter.operator === 'raw'
          ? { ...filter, rawSql: `${ctx.dialect.quoteIdentifier('score')} > 25` }
          : filter;
      expect(await idsMatching(ctx, group('and', [item]))).toEqual(expected);
    });
  }

  it('combines nested groups and ignores disabled items', async () => {
    const filters = group('and', [
      group('or', [condition('id', 'eq', 1), condition('id', 'eq', 2)]),
      condition('score', 'gte', 20),
      { ...condition('name', 'eq', 'nobody'), enabled: false },
      group('or', [condition('id', 'eq', 3)], false),
    ]);
    expect(await idsMatching(ctx, filters)).toEqual([2]);
  });

  it('treats an empty group and no filter as everything', async () => {
    expect(await idsMatching(ctx, group('and', []))).toEqual([1, 2, 3, 4, 5]);
    expect(await idsMatching(ctx, null)).toEqual([1, 2, 3, 4, 5]);
  });
}

export function countGroup(ctx: SuiteContext): void {
  it('counts all rows and filtered rows', async () => {
    const ref = await filterProbe(ctx);
    const all = await run(ctx.session, await ctx.dialect.count({ ref, filters: null }));
    expect(toNumber(all.rows[0]?.[0])).toBe(5);
    const some = await run(
      ctx.session,
      await ctx.dialect.count({ ref, filters: group('and', [condition('score', 'gte', 20)]) }),
    );
    expect(toNumber(some.rows[0]?.[0])).toBe(3);
  });
}

const editsProbe = (ctx: SuiteContext) =>
  ctx.table('suite_probe_edits', [column('id', 'integer', false), column('name', 'varchar(100)')], []);

export function rowChangesGroup(ctx: SuiteContext): void {
  it('inserts without RETURNING', async () => {
    const ref = await editsProbe(ctx);
    const [inserted] = await ctx.change(ref, [{ op: 'insert', values: { id: 1, name: 'first' } }]);
    expect(inserted?.result.rowsAffected).toBe(1);
    expect(await ctx.values(ref, 'name', 'id')).toEqual(['first']);
  });

  it('inserts with RETURNING where the engine supports it', async () => {
    const ref = await editsProbe(ctx);
    if (ctx.capabilities.returning === 'none') return;
    const [inserted] = await ctx.change(ref, [{ op: 'insert', values: { id: 2, name: 'second' } }], true);
    expect(inserted?.result.returnedRows).toBe(true);
    expect(inserted?.rows[0]).toContain('second');
  });

  it('updates and deletes by key', async () => {
    const ref = await editsProbe(ctx);
    const returning = ctx.capabilities.returning === 'full';
    const [updated] = await ctx.change(
      ref,
      [{ op: 'update', key: { id: 1 }, set: { name: 'changed' } }],
      returning,
    );
    expect(updated?.result.rowsAffected).toBe(1);
    if (returning) expect(updated?.rows[0]).toContain('changed');
    expect(await ctx.values(ref, 'name', 'id')).toContain('changed');
    const [deleted] = await ctx.change(ref, [{ op: 'delete', key: { id: 1 } }]);
    expect(deleted?.result.rowsAffected).toBe(1);
    expect((await ctx.values(ref, 'id', 'id')).map(toNumber)).not.toContain(1);
  });

  it('generates byte-identical SQL for identical input', async () => {
    const ref = await editsProbe(ctx);
    const structure = await ctx.session.introspector.table(ref);
    const input = {
      ref,
      structure,
      keyColumns: ['id'],
      changes: [
        { op: 'insert' as const, values: { id: 7, name: "o'brien" } },
        { op: 'update' as const, key: { id: 7 }, set: { name: null } },
        { op: 'delete' as const, key: { id: 7 } },
      ],
      returning: true,
    };
    expect(await ctx.dialect.rowChanges(input)).toEqual(await ctx.dialect.rowChanges(structuredClone(input)));
  });
}

export function structureGroup(ctx: SuiteContext): void {
  const name = 'suite_probe_structure';
  const apply = async (ref: ObjectRef, change: TableChange): Promise<TableStructure> => {
    const current = await ctx.session.introspector.table(ref);
    const { statements } = await ctx.dialect.structure(
      { kind: 'alterTable', ref, changes: [change] },
      current,
    );
    for (const sql of statements) await run(ctx.session, sql);
    return ctx.session.introspector.table(ref);
  };
  const probe = () => ctx.table(name, [column('id', 'integer', false), column('name', 'varchar(100)')], []);

  it('adds, renames and drops a column', async () => {
    const ref = await probe();
    let s = await apply(ref, { kind: 'addColumn', column: column('note', 'varchar(200)') });
    expect(s.columns.map((c) => c.name)).toContain('note');
    s = await apply(ref, { kind: 'renameColumn', name: 'note', newName: 'memo' });
    expect(s.columns.map((c) => c.name)).toEqual(expect.arrayContaining(['memo']));
    expect(s.columns.map((c) => c.name)).not.toContain('note');
    s = await apply(ref, { kind: 'dropColumn', name: 'memo' });
    expect(s.columns.map((c) => c.name)).not.toContain('memo');
  });

  // An engine that can't add a plain index declares the case (WP 5.5): its dialect refuses one with UNSUPPORTED.
  const noIndex = ctx.options.skipCases?.['structure.addIndex'];
  const index: TableChange = {
    kind: 'addIndex',
    index: { name: `${name}_name_idx`, columns: [{ name: 'name' }], unique: false },
  };
  it(
    noIndex === undefined
      ? 'adds an index'
      : `refuses to add an index with UNSUPPORTED (adding one skipped: ${noIndex})`,
    async () => {
      const ref = await probe();
      if (noIndex === undefined) {
        const s = await apply(ref, index);
        expect(s.indexes.some((i) => i.name === `${name}_name_idx`)).toBe(true);
        return;
      }
      const current = await ctx.session.introspector.table(ref);
      let refused: unknown = null;
      try {
        await ctx.dialect.structure({ kind: 'alterTable', ref, changes: [index] }, current);
      } catch (error) {
        refused = error;
      }
      expect(isSuiteError(refused) && refused.code).toBe('UNSUPPORTED');
    },
  );

  const noForeignKey = ctx.options.skipCases?.['structure.addForeignKey'];
  it.skipIf(noForeignKey !== undefined)(
    noForeignKey === undefined ? 'adds a foreign key' : `adds a foreign key (skipped: ${noForeignKey})`,
    async () => {
      const ref = await probe();
      const reference = await ctx.customerReference(name, 'setNull');
      await apply(ref, { kind: 'addColumn', column: reference.column });
      const s = await apply(ref, { kind: 'addForeignKey', foreignKey: reference.foreignKey });
      expect(
        s.foreignKeys.some((f) => f.referencedTable === 'suite_customers' && f.columns[0] === 'customer_id'),
      ).toBe(true);
    },
  );

  it('sets a comment', async () => {
    const ref = await probe();
    const s = await apply(ref, { kind: 'setComment', comment: 'probe comment' });
    expect(s.comment).toBe('probe comment');
  });
}
