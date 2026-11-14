import { describe, expect, it } from 'vitest';

import { buildModel, inScope, tableKey, type DiagramModel } from '../model/model';
import {
  MYSQL_SCOPE,
  mysqlShop,
  POSTGRES_SCOPE,
  postgresShop,
  SQLITE_SCOPE,
  sqliteShop,
  structure,
} from './fixtures';

// The diagram's model (WP 5.8 plan §2.3): tables, their columns with key markers, and one edge per foreign key. Where
// the referenced table lives follows the engine's capabilities (schemas or not), never its id.

const key = (database: string | null, schema: string | null, name: string) =>
  tableKey({ database, schema, name });
const edge = (model: DiagramModel, name: string) => {
  const found = model.edges.find((e) => e.name === name);
  if (!found) throw new Error(`no edge ${name}`);
  return found;
};
const table = (model: DiagramModel, k: string) => model.tables.find((t) => t.key === k);

describe('buildModel', () => {
  const pg = buildModel(postgresShop, POSTGRES_SCOPE, true);

  it('draws one edge per foreign key, a composite key’s columns paired in key order', () => {
    expect(pg.edges).toHaveLength(7);
    expect(edge(pg, 'shipment_lines_line_fk')).toMatchObject({
      from: { key: key('shop', 'public', 'shipment_lines'), columns: ['order_id', 'line_no'] },
      to: { key: key('shop', 'public', 'order_lines'), columns: ['order_id', 'line_no'] },
      self: false,
    });
  });

  it('marks one-to-one, optional and self-referencing ends', () => {
    expect(edge(pg, 'orders_customer_fk')).toMatchObject({ many: true, optional: false, self: false });
    expect(edge(pg, 'orders_coupon_fk')).toMatchObject({ many: true, optional: true });
    // The key is the table's primary key, or a unique index on exactly its columns: one row per referenced row.
    expect(edge(pg, 'user_profiles_user_fk').many).toBe(false);
    expect(edge(pg, 'passports_customer_fk').many).toBe(false);
    expect(edge(pg, 'categories_parent_fk')).toMatchObject({ self: true, optional: true, many: true });
  });

  it('draws a Postgres key into another schema to a stub in that schema, never to the same-named table here', () => {
    const auditor = edge(pg, 'orders_auditor_fk');
    expect(auditor.to.key).toBe(key('shop', 'audit', 'customers'));
    expect(table(pg, auditor.to.key)).toMatchObject({
      stub: true,
      columns: [],
      ref: { connectionId: 'c1', database: 'shop', schema: 'audit', name: 'customers', kind: 'table' },
    });
    expect(table(pg, key('shop', 'public', 'customers'))?.stub).toBe(false);
  });

  it('without schemas, takes a null referencedSchema as this database and a named one as another database', () => {
    const my = buildModel(mysqlShop, MYSQL_SCOPE, false);
    expect(edge(my, 'orders_customer_fk').to.key).toBe(key('shop', null, 'customers'));
    const stock = edge(my, 'orders_stock_fk');
    expect(stock.to.key).toBe(key('warehouse', null, 'stock'));
    expect(table(my, stock.to.key)?.stub).toBe(true);
    expect(my.edges.some((e) => e.to.key === key('shop', null, 'stock'))).toBe(false);
  });

  it('names a key without a name by its position, so every edge id is unique (SQLite)', () => {
    const lite = buildModel(sqliteShop, SQLITE_SCOPE, false);
    expect(lite.edges.map((e) => e.name)).toEqual(['fk_1', 'fk_2']);
    expect(new Set(lite.edges.map((e) => e.id)).size).toBe(2);
    expect(lite.tables.every((t) => !t.stub)).toBe(true);
  });

  it('marks primary, foreign and unique columns', () => {
    const columns = (name: string) =>
      Object.fromEntries((table(pg, key('shop', 'public', name))?.columns ?? []).map((c) => [c.name, c]));
    expect(columns('orders')['id']).toMatchObject({ primaryKey: true, foreignKey: false, unique: false });
    expect(columns('orders')['customer_id']).toMatchObject({ primaryKey: false, foreignKey: true });
    expect(columns('orders')['coupon_id']).toMatchObject({ foreignKey: true, nullable: true });
    expect(columns('customers')['email']).toMatchObject({
      unique: true,
      foreignKey: false,
      dataType: 'text',
    });
    expect(columns('passports')['customer_id']).toMatchObject({ unique: true, foreignKey: true });
    // A column of a composite unique key isn't unique on its own.
    expect(columns('order_lines')['line_no']).toMatchObject({ primaryKey: true, unique: false });
  });

  it('keeps the comment, the scope and every table in key order, whatever the input order', () => {
    const commented = [...postgresShop, structure('zebra', { columns: ['id'], comment: 'Striped' })];
    const forwards = buildModel(commented, POSTGRES_SCOPE, true);
    const backwards = buildModel([...commented].reverse(), POSTGRES_SCOPE, true);
    expect(backwards).toEqual(forwards);
    const keys = forwards.tables.map((t) => t.key);
    expect(keys).toEqual([...keys].sort());
    expect(table(forwards, key('shop', 'public', 'zebra'))?.comment).toBe('Striped');
    expect(forwards.scope).toEqual(POSTGRES_SCOPE);
  });

  it('keeps the first of two structures of one table', () => {
    const twice = [...postgresShop, structure('notes', { columns: ['other'] })];
    const notes = table(buildModel(twice, POSTGRES_SCOPE, true), key('shop', 'public', 'notes'));
    expect(notes?.columns.map((c) => c.name)).toEqual(['id', 'body']);
  });
});

describe('tableKey', () => {
  it('tells tables of one name in different schemas and databases apart', () => {
    const keys = [
      key('shop', 'public', 'a'),
      key('shop', 'audit', 'a'),
      key('other', 'public', 'a'),
      key(null, null, 'a'),
    ];
    expect(new Set(keys).size).toBe(4);
  });
});

// ERD-5 on SQLite (dev run 2026-11-14): the picker keeps a search result in the diagram's scope. SQLite's search names
// no database while its tab is on `main`, which dropped every table before.
describe('a search result in the diagram’s scope', () => {
  it('matches its schema, and its database unless either names none', () => {
    expect(inScope({ database: null, schema: null }, { database: 'main', schema: null })).toBe(true);
    expect(inScope({ database: 'shop', schema: 'app' }, { database: 'shop', schema: 'app' })).toBe(true);
    expect(inScope({ database: 'shop', schema: 'app' }, { database: null, schema: 'app' })).toBe(true);
    expect(inScope({ database: 'other', schema: 'app' }, { database: 'shop', schema: 'app' })).toBe(false);
    expect(inScope({ database: 'shop', schema: 'audit' }, { database: 'shop', schema: 'app' })).toBe(false);
  });
});
