import type { TableStructure } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { addDiagramObjects, ER_SCHEMA, ER_TABLES, HOSTILE_TABLE } from '../src/fixtures/er';
import { SCENARIOS } from '../src/fixtures/scenarios';
import { buildServer, structureOf } from '../src/fixtures/servers';

// The `erDiagram` scenario (WP 5.8 plan §2.9): 300 tables in schema `app` of prod-eu's `shop`, with every kind of key
// the diagram draws, a key into schema `audit`, a hostile table name, and an empty schema for the empty state.

function server() {
  const built = buildServer('c', 'postgres');
  addDiagramObjects(built);
  const shop = built.databases.get('shop');
  const structure = (schema: string, name: string): TableStructure => {
    const relation = shop?.schemas.get(schema)?.relations.get(name);
    if (!relation) throw new Error(`no ${schema}.${name}`);
    return structureOf(built, relation);
  };
  return { built, shop, structure };
}

describe('the erDiagram scenario', () => {
  it('is a scenario of its own, with the fixtures', () => {
    expect(SCENARIOS.erDiagram).toMatchObject({
      name: 'erDiagram',
      fixtures: true,
      erDiagram: true,
      huge: false,
    });
    expect(SCENARIOS.default.erDiagram).toBe(false);
  });

  it('adds 300 tables to schema app, a table to schema audit and an empty schema', () => {
    const { shop } = server();
    expect(shop?.schemas.get(ER_SCHEMA)?.relations.size).toBe(ER_TABLES);
    expect([...(shop?.schemas.get('audit')?.relations.keys() ?? [])]).toEqual(['actors']);
    expect(shop?.schemas.get('scratch')?.relations.size).toBe(0);
  });

  it('reports a composite key with its columns in key order, and the table it references knows', () => {
    const { structure } = server();
    expect(structure('app', 'sales_shipment_lines').foreignKeys).toEqual([
      expect.objectContaining({
        columns: ['order_id', 'line_no'],
        referencedSchema: 'app',
        referencedTable: 'sales_order_lines',
        referencedColumns: ['order_id', 'line_no'],
      }),
    ]);
    expect(structure('app', 'sales_order_lines').referencedBy).toContainEqual({
      schema: 'app',
      table: 'sales_shipment_lines',
      name: 'sales_shipment_lines_line_fk',
      columns: ['order_id', 'line_no'],
    });
  });

  it('has a key into schema audit, a self-reference, a one-to-one key, a cycle and a nullable key', () => {
    const { structure } = server();
    const keys = (name: string) =>
      structure('app', name).foreignKeys.map((fk) => [fk.referencedSchema, fk.referencedTable]);
    expect(keys('sales_orders')).toContainEqual(['audit', 'actors']);
    expect(keys('tree_nodes')).toEqual([['app', 'tree_nodes']]);
    expect(structure('app', 'acct_user_profiles').primaryKey).toEqual(['user_id']);
    expect(keys('acct_user_profiles')).toEqual([['app', 'acct_users']]);
    expect(keys('cyc_a')).toEqual([['app', 'cyc_b']]);
    expect(keys('cyc_b')).toEqual([['app', 'cyc_a']]);
    expect(structure('app', 'tree_nodes').columns.find((c) => c.name === 'parent_id')?.nullable).toBe(true);
    // audit.actors is referenced from app, so its referencedBy names the other schema.
    expect(structure('audit', 'actors').referencedBy).toContainEqual(
      expect.objectContaining({ schema: 'app', table: 'sales_orders', columns: ['audited_by'] }),
    );
  });

  it('keeps every app table’s keys inside app or audit, and no shop table is referenced from app', () => {
    const { shop, structure } = server();
    for (const name of shop?.schemas.get('app')?.relations.keys() ?? [])
      for (const fk of structure('app', name).foreignKeys)
        expect(['app', 'audit']).toContain(fk.referencedSchema);
    expect(structure('public', 'customers').referencedBy.every((r) => r.schema !== 'app')).toBe(true);
  });

  it('has a hostile table name and comment', () => {
    const { structure } = server();
    const hostile = structure('app', HOSTILE_TABLE);
    expect(HOSTILE_TABLE).toContain('<script>');
    expect(hostile.comment).toMatch(/\n/);
    expect(hostile.columns.some((c) => c.name.includes('\u202E'))).toBe(true);
  });
});
