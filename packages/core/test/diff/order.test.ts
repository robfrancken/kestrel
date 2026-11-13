import type { ForeignKeyDef, TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { compareModels } from '#core/diff/compare';
import type { ScopeModel, TextObject } from '#core/diff/model';
import { scriptSelection } from '#core/diff/script';
import { col, OPTIONS, readableDialect, scope, table, tableRef } from './models';

// The script's order (WP 5.12 §2.4): phases 0–8, foreign keys dropped first and added last, dependents of a dropped
// or recreated object dropped before it and created after it.

const dialect = readableDialect();
const id = col('id', 'integer', { nullable: false });

const fk = (name: string, to: string): ForeignKeyDef => ({
  name,
  columns: [`${to}_id`],
  referencedSchema: 'public',
  referencedTable: to,
  referencedColumns: ['id'],
  onUpdate: 'noAction',
  onDelete: 'noAction',
});

const view = (name: string, sql: string): TextObject => ({
  ref: tableRef(name, 'public', 'view'),
  ddl: `CREATE VIEW public.${name} AS ${sql}`,
});

/** Compares, selects every item (or those `pick` keeps) and scripts them. */
async function script(source: ScopeModel, target: ScopeModel, pick: (name: string) => boolean = () => true) {
  const comparison = await compareModels(source, target, OPTIONS, dialect);
  const selection = comparison.items.filter((i) => pick(i.name)).map((i) => i.id);
  return scriptSelection({ planned: comparison.planned, target }, selection, dialect, true);
}

/** The position of the first statement that starts with `prefix`; fails when there is none. */
const at = (statements: string[], prefix: string): number => {
  const found = statements.findIndex((s) => s.startsWith(prefix));
  if (found < 0) throw new Error(`No statement starts with ${prefix}:\n${statements.join('\n')}`);
  return found;
};

describe('phases', () => {
  it('drops keys, triggers, views and tables, then creates types, tables, views, triggers and keys', async () => {
    const orders = (extra: Partial<TableStructure>) =>
      table('orders', [id, col('customers_id', 'integer'), ...(extra.columns ?? [])], {
        primaryKey: ['id'],
        ...extra,
      });
    const target = scope('public', {
      tables: [
        orders({ columns: [], foreignKeys: [fk('orders_customers_fk', 'customers')] }),
        table('customers', [id]),
        table('legacy', [id]),
      ],
      triggers: [
        {
          table: 'orders',
          ref: tableRef('old_trigger', 'public', 'trigger'),
          ddl: 'CREATE TRIGGER old_trigger AFTER INSERT ON public.orders EXECUTE FUNCTION f()',
        },
      ],
      views: [view('old_view', 'SELECT 1')],
    });
    const source = scope('public', {
      tables: [
        orders({ columns: [col('note')], foreignKeys: [fk('orders_customers_fk2', 'customers')] }),
        table('customers', [id]),
        table('audit', [id]),
      ],
      triggers: [
        {
          table: 'orders',
          ref: tableRef('new_trigger', 'public', 'trigger'),
          ddl: 'CREATE TRIGGER new_trigger AFTER INSERT ON public.orders EXECUTE FUNCTION f()',
        },
      ],
      views: [view('new_view', 'SELECT 2')],
      enums: [
        {
          ref: tableRef('mood', 'public', 'type'),
          values: ['ok'],
          ddl: "CREATE TYPE public.mood AS ENUM ('ok')",
        },
      ],
    });
    const { statements } = await script(source, target);
    const order = [
      'ALTER TABLE "public"."orders" DROP CONSTRAINT "orders_customers_fk"',
      'DROP TRIGGER',
      'DROP VIEW "public"."old_view"',
      'DROP TABLE "public"."legacy"',
      'CREATE TYPE public.mood',
      'CREATE TABLE "public"."audit"',
      'ALTER TABLE "public"."orders" ADD COLUMN "note"',
      'CREATE VIEW public.new_view',
      'CREATE TRIGGER new_trigger',
      'ALTER TABLE "public"."orders" ADD CONSTRAINT "orders_customers_fk2"',
    ].map((prefix) => at(statements, prefix));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('creates both tables of a foreign-key cycle, then both keys', async () => {
    const a = table('a', [id, col('b_id', 'integer')], { foreignKeys: [fk('a_b', 'b')] });
    const b = table('b', [id, col('a_id', 'integer')], { foreignKeys: [fk('b_a', 'a')] });
    expect((await script(scope('public', { tables: [a, b] }), scope('public'))).statements).toEqual([
      'CREATE TABLE "public"."a" (…)',
      'CREATE TABLE "public"."b" (…)',
      'ALTER TABLE "public"."a" ADD CONSTRAINT "a_b" FOREIGN KEY',
      'ALTER TABLE "public"."b" ADD CONSTRAINT "b_a" FOREIGN KEY',
    ]);
  });

  it('drops the keys of a cycle before dropping its tables', async () => {
    const a = table('a', [id, col('b_id', 'integer')], { foreignKeys: [fk('a_b', 'b')] });
    const b = table('b', [id, col('a_id', 'integer')], { foreignKeys: [fk('b_a', 'a')] });
    expect((await script(scope('public'), scope('public', { tables: [a, b] }))).statements).toEqual([
      'ALTER TABLE "public"."b" DROP CONSTRAINT "b_a"',
      'ALTER TABLE "public"."a" DROP CONSTRAINT "a_b"',
      'DROP TABLE "public"."a"',
      'DROP TABLE "public"."b"',
    ]);
  });

  it('drops a table that references another before that one', async () => {
    const parent = table('parent', [id]);
    const kid = table('kid', [id, col('parent_id', 'integer')], {
      foreignKeys: [fk('kid_parent', 'parent')],
    });
    const { statements } = await script(scope('public'), scope('public', { tables: [parent, kid] }));
    expect(at(statements, 'DROP TABLE "public"."kid"')).toBeLessThan(
      at(statements, 'DROP TABLE "public"."parent"'),
    );
  });

  // SQLite writes a new table's keys inside its CREATE TABLE (no ALTER adds one later), so the table a key references
  // is created first, whatever the names' order ("suite_note_tags" sorts before "suite_notes").
  it('creates a SQLite table after the new table its key references', async () => {
    const notes = table('suite_notes', [id], { schema: null });
    const tags = table('suite_note_tags', [id, col('suite_notes_id', 'integer')], {
      schema: null,
      foreignKeys: [fk('suite_note_tags_fk_1', 'suite_notes')],
    });
    const { statements } = await script(
      scope(null, { tables: [notes, tags] }, 'sqlite'),
      scope(null, {}, 'sqlite'),
    );
    const created = statements.filter((s) => s.startsWith('CREATE TABLE'));
    expect(created).toHaveLength(2);
    expect(created[0]).toContain('suite_notes');
    expect(created[1]).toContain('suite_note_tags');
    expect(created[1]).toContain('FOREIGN KEY suite_note_tags_fk_1');
  });
});

describe('dependencies', () => {
  it('drops a view on a view before it, and creates it after', async () => {
    const target = scope('public', {
      views: [view('v1', 'SELECT id FROM t'), view('v2', 'SELECT id FROM v1')],
    });
    const source = scope('public', {
      views: [view('v1', 'SELECT id, 1 AS x FROM t'), view('v2', 'SELECT id, x FROM v1')],
    });
    expect((await script(source, target)).statements).toEqual([
      'DROP VIEW "public"."v2"',
      'DROP VIEW "public"."v1"',
      'CREATE VIEW public.v1 AS SELECT id, 1 AS x FROM t',
      'CREATE VIEW public.v2 AS SELECT id, x FROM v1',
    ]);
  });

  it('drops and recreates an unchanged view over a column whose type changes, and says so', async () => {
    const totals = view('totals', 'SELECT sum(total) FROM orders');
    const orders = (type: string) => table('orders', [id, col('total', type)], { primaryKey: ['id'] });
    const out = await script(
      scope('public', { tables: [orders('numeric(12,2)')], views: [totals] }),
      scope('public', { tables: [orders('numeric(10,2)')], views: [totals] }),
      (name) => name === 'total',
    );
    expect(out.statements).toEqual([
      'DROP VIEW "public"."totals"',
      'ALTER TABLE "public"."orders" ALTER COLUMN "total" TYPE numeric(12,2)',
      'CREATE VIEW public.totals AS SELECT sum(total) FROM orders',
    ]);
    expect(out.warnings.join('\n')).toContain('Recreates view totals, which depends on orders');
  });

  it('keeps name order for a cycle between two views, and warns', async () => {
    const target = scope('public', { views: [view('a', 'SELECT * FROM b'), view('b', 'SELECT * FROM a')] });
    const source = scope('public', { views: [view('a', 'SELECT 1 FROM b'), view('b', 'SELECT 1 FROM a')] });
    const out = await script(source, target);
    expect(out.statements.map((s) => s.slice(0, 22))).toEqual([
      'DROP VIEW "public"."a"',
      'DROP VIEW "public"."b"',
      'CREATE VIEW public.a A',
      'CREATE VIEW public.b A',
    ]);
    expect(out.warnings.join('\n')).toMatch(/cycle/i);
  });
});
