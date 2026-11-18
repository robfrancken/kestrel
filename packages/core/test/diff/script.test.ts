import { createFakeDialect } from '@suite/driver-api';
import { splitStatements } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { compareModels } from '#core/diff/compare';
import type { ScopeModel } from '#core/diff/model';
import { scriptSelection } from '#core/diff/script';
import { col, OPTIONS, readableDialect, scope, table, tableRef } from './models';

// scriptSelection (WP 5.12 §2.4): the selected items' statements, with what the gate needs to know about them.

const id = col('id', 'integer', { nullable: false });
const orders = (...columns: ReturnType<typeof col>[]) =>
  table('orders', [id, ...columns], { primaryKey: ['id'] });

async function run(
  source: ScopeModel,
  target: ScopeModel,
  options: {
    dialect?: ReturnType<typeof readableDialect>;
    transactionalDdl?: boolean;
    pick?: (name: string) => boolean;
  } = {},
) {
  const dialect = options.dialect ?? readableDialect();
  const comparison = await compareModels(source, target, OPTIONS, dialect);
  const selection = comparison.items.filter((i) => options.pick?.(i.name) ?? true).map((i) => i.id);
  return {
    comparison,
    script: await scriptSelection(
      { planned: comparison.planned, target },
      selection,
      dialect,
      options.transactionalDdl ?? true,
    ),
  };
}

describe('scriptSelection', () => {
  it('refuses an item id the diff does not have', async () => {
    const { comparison } = await run(scope('public', { tables: [orders()] }), scope('public'));
    await expect(
      scriptSelection(
        { planned: comparison.planned, target: scope('public') },
        ['i1', 'i99'],
        readableDialect(),
        true,
      ),
    ).rejects.toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unknownDiffItem' } }),
    );
  });

  it('is transactional only when the engine and every statement are', async () => {
    const source = scope('public', { tables: [orders(col('note'))] });
    const target = scope('public', { tables: [orders()] });
    expect((await run(source, target)).script.transactional).toBe(true);
    expect((await run(source, target, { transactionalDdl: false })).script.transactional).toBe(false);
    // A SQLite-style rebuild brings its own transaction control.
    expect(
      (await run(source, target, { dialect: readableDialect({ rebuild: true }) })).script.transactional,
    ).toBe(false);
  });

  it('writes text that splits back into exactly its statements, fake trailers and all', async () => {
    const source = scope('public', { tables: [orders(col('note')), table('audit', [id])] });
    const { script } = await run(source, scope('public', { tables: [orders()] }), {
      dialect: createFakeDialect(),
    });
    expect(script.statements.length).toBeGreaterThan(1);
    expect(splitStatements(script.text, 'postgres').map((s) => s.text.trim())).toEqual(
      script.statements.map((s) => s.trim()),
    );
  });

  it('refuses source DDL that holds a second statement, and runs nothing of it', async () => {
    const source = scope('public', {
      views: [{ ref: tableRef('v', 'public', 'view'), ddl: 'CREATE VIEW v AS SELECT 1; DROP TABLE t' }],
      tables: [table('audit', [id])],
    });
    const { script } = await run(source, scope('public'));
    expect(script.statements).toEqual(['CREATE TABLE "public"."audit" (…)']);
    expect(script.statements.join('\n')).not.toContain('DROP');
    expect(script.warnings.join('\n')).toContain('view v');
  });

  it('refuses a statement that ends inside an unterminated token, and scripts the rest', async () => {
    const base = readableDialect();
    const dialect: typeof base = {
      ...base,
      structure: (op, current) =>
        op.kind === 'createTable' && op.table.name === 'broken'
          ? {
              statements: ["CREATE TABLE broken (note text DEFAULT 'oops"],
              warnings: [],
              transactional: true,
            }
          : base.structure(op, current),
    };
    const { script } = await run(
      scope('public', { tables: [table('audit', [id]), table('broken', [id])] }),
      scope('public'),
      {
        dialect,
      },
    );
    expect(script.statements).toEqual(['CREATE TABLE "public"."audit" (…)']);
    expect(script.warnings.join('\n')).toContain('broken');
  });

  it('keeps a view’s comment statements, which are part of its DDL', async () => {
    const ddl = "CREATE OR REPLACE VIEW public.v AS SELECT 1;\n\nCOMMENT ON VIEW public.v IS 'x';";
    const { script } = await run(
      scope('public', { views: [{ ref: tableRef('v', 'public', 'view'), ddl }] }),
      scope('public'),
    );
    expect(script.statements).toEqual([
      'CREATE OR REPLACE VIEW public.v AS SELECT 1',
      "COMMENT ON VIEW public.v IS 'x'",
    ]);
  });

  it('marks exactly the statements of destructive items as losing data', async () => {
    const source = scope('public', { tables: [orders(col('added'))] });
    const target = scope('public', { tables: [orders(col('dropped'))] });
    const { script, comparison } = await run(source, target);
    expect(script.statements).toEqual([
      'ALTER TABLE "public"."orders" ADD COLUMN "added" text',
      'ALTER TABLE "public"."orders" DROP COLUMN "dropped"',
    ]);
    expect([...script.dataLossStatements]).toEqual([1]);
    expect(script.destructiveItemIds).toEqual(
      comparison.items.filter((i) => i.name === 'dropped').map((i) => i.id),
    );
  });

  it('marks a whole rebuild as losing data when one of its changes does', async () => {
    // SQLite rebuilds the table once for all of its changes.
    const source = scope(null, { tables: [orders(col('added'))] }, 'sqlite');
    const target = scope(null, { tables: [orders(col('dropped'))] }, 'sqlite');
    const { script } = await run(source, target, { dialect: readableDialect({ rebuild: true }) });
    expect(script.dataLossStatements.size).toBe(script.statements.length);
  });

  it('renames a table the user paired before changing it', async () => {
    const source = scope('public', {
      tables: [table('purchases', [id, col('note')], { primaryKey: ['id'] })],
    });
    const target = scope('public', { tables: [orders()] });
    const dialect = readableDialect();
    const comparison = await compareModels(
      source,
      target,
      { ...OPTIONS, renames: [{ kind: 'table', table: null, source: 'purchases', target: 'orders' }] },
      dialect,
    );
    const out = await scriptSelection(
      { planned: comparison.planned, target },
      comparison.items.map((i) => i.id),
      dialect,
      true,
    );
    expect(out.statements).toEqual([
      'ALTER TABLE "public"."orders" RENAME TO "purchases"',
      'ALTER TABLE "public"."purchases" ADD COLUMN "note" text',
    ]);
  });

  it('warns about an item it cannot script, and scripts the rest', async () => {
    const generated = col('total_tax', 'numeric', { generated: { expression: 'total * 1.1', stored: true } });
    const { script } = await run(
      scope('public', { tables: [orders(generated), table('audit', [id])] }),
      scope('public', { tables: [orders()] }),
    );
    expect(script.statements).toEqual(['CREATE TABLE "public"."audit" (…)']);
    expect(script.warnings.join('\n')).toContain('orders.total_tax');
  });
});
