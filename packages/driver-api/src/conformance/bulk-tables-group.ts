import type { ObjectRef, TableStructure } from '@suite/contracts';
import { expect, it, type TestContext } from 'vitest';

import type { IntrospectOptions } from '../types';
import { column, type SuiteContext } from './context';

// The bulkTables group (WP 5.12): `Introspector.tables(scope)` returns every table and view of a scope, each as
// `table(ref)` returns it, in a fixed number of catalog statements however many tables the scope holds. The method
// is optional: without it the group skips as not supported, unless the driver declares it with `options.bulkTables`.

/** How many tables the statement-count test adds to the scope. */
const EXTRA_TABLES = 20;

const label = (ref: ObjectRef): string => `${ref.kind}:${ref.name}`;

/**
 * What `tables()` and `table()` must agree on. `info` may hold statistics that move between two calls (sizes, row
 * estimates), so only its keys count; `referencedBy` may come in any order.
 */
const comparable = (s: TableStructure) => ({
  ...s,
  referencedBy: [...s.referencedBy].sort((a, b) =>
    `${a.schema ?? ''}.${a.table}.${a.name}`.localeCompare(`${b.schema ?? ''}.${b.table}.${b.name}`),
  ),
  info: Object.keys(s.info).sort(),
});

export function bulkTablesGroup(ctx: SuiteContext): void {
  /** `tables()` of the test scope. Skips the running test when the driver has none and doesn't declare it. */
  async function tables(test: TestContext, opts?: IntrospectOptions): Promise<TableStructure[]> {
    const { introspector } = ctx.session;
    if (introspector.tables) return introspector.tables(ctx.scope(), opts);
    if (ctx.options.bulkTables)
      throw new Error('The driver declares bulkTables, but its introspector has no tables()');
    test.skip('not supported: Introspector.tables');
    return [];
  }

  // An engine without foreign keys or plain indexes declares their cases (WP 5.5): its extra tables have neither.
  const noForeignKeys = ctx.options.skipCases?.['introspection.foreignKeys'] !== undefined;
  const noIndexes = ctx.options.skipCases?.['structure.addIndex'] !== undefined;

  /**
   * Adds EXTRA_TABLES tables, each with an index and a foreign key to suite_customers (unless the engine declared it has
   * neither), to `added` as it goes.
   */
  async function addTables(added: ObjectRef[]): Promise<void> {
    const reference = await ctx.customerReference('suite_bulk', 'cascade');
    for (let i = 1; i <= EXTRA_TABLES; i++) {
      const name = `suite_bulk_${i}`;
      added.push(
        await ctx.table(name, [column('id', 'integer', false), reference.column], [], {
          indexes: noIndexes
            ? []
            : [{ name: `${name}_customer_idx`, columns: [{ name: 'customer_id' }], unique: false }],
          foreignKeys: noForeignKeys ? [] : [{ ...reference.foreignKey, name: `${name}_customer_fkey` }],
        }),
      );
    }
  }

  it('lists every table and view of the scope once, as objects() does', async (test) => {
    const labels = (await tables(test)).map((s) => label(s.ref));
    const listed = await ctx.session.introspector.objects(ctx.scope(), ['table', 'view', 'materializedView']);
    expect(new Set(labels).size).toBe(labels.length);
    expect([...labels].sort()).toEqual(listed.map((n) => label(n.ref)).sort());
    expect(labels).toEqual(
      expect.arrayContaining([
        'table:suite_customers',
        'table:suite_orders',
        'table:suite_nokey',
        'view:suite_view',
      ]),
    );
  });

  it('returns each one as table(ref) does', async (test) => {
    for (const structure of await tables(test)) {
      const single = await ctx.session.introspector.table(structure.ref);
      expect(comparable(structure), label(structure.ref)).toEqual(comparable(single));
    }
  });

  it(`sends as many statements with ${EXTRA_TABLES} more tables in the scope`, async (test) => {
    const counted = async () => {
      let statements = 0;
      const structures = await tables(test, { onStatement: () => statements++ });
      return { structures, statements };
    };
    const before = await counted();
    if (ctx.options.introspectionStatements !== true) test.skip('needs the introspectionStatements option');
    expect(before.statements).toBeGreaterThan(0);
    const extras: ObjectRef[] = [];
    try {
      await addTables(extras);
      const after = await counted();
      expect(after.statements).toBe(before.statements);
      const byName = new Map(after.structures.map((s) => [s.ref.name, s]));
      for (const ref of extras)
        expect(
          byName.get(ref.name)?.foreignKeys.map((f) => f.referencedTable),
          ref.name,
        ).toEqual(noForeignKeys ? [] : ['suite_customers']);
    } finally {
      for (const ref of extras) await ctx.dropTable(ref);
    }
  });
}
