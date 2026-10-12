import type { ColumnMeta, ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { decideEditability, fromRelation, joinsSources, resultSource } from '../../src/runtime/editability';

// Editability of a query result (WP 3.1, spec 02 §2.5): one source table, its key present, no computed columns, and
// a connection that isn't read-only.

const col = (name: string, source: { table: string; column: string } | null = null): ColumnMeta => ({
  name,
  typeName: 'text',
  kind: 'text',
  nullable: null,
  source: source ? { database: 'app', schema: 'public', ...source } : null,
});

const t = (column: string, table = 'people') => ({ table, column });

const people: ObjectRef = {
  connectionId: 'c1',
  database: 'app',
  schema: 'public',
  name: 'people',
  kind: 'table',
};
const keyed = (keyColumns: string[] | null) => ({ table: people, keyColumns });

describe('resultSource', () => {
  it('finds the one table every column comes from', () => {
    expect(resultSource([col('id', t('id')), col('n', t('name'))])).toEqual({
      table: { database: 'app', schema: 'public', table: 'people' },
    });
  });

  it('reports multipleTables for columns from two tables', () => {
    expect(resultSource([col('id', t('id')), col('title', t('title', 'posts'))])).toEqual({
      reason: 'multipleTables',
    });
  });

  it('reports computedColumns when some columns have no source', () => {
    expect(resultSource([col('id', t('id')), col('total')])).toEqual({ reason: 'computedColumns' });
  });

  it('reports unknownSource when no column has a source', () => {
    expect(resultSource([col('count')])).toEqual({ reason: 'unknownSource' });
  });

  it('reports multipleTables for a statement that joins, even when the sources are one table', () => {
    expect(resultSource([col('id', t('id')), col('id', t('id'))], { joined: true })).toEqual({
      reason: 'multipleTables',
    });
  });
});

describe('decideEditability', () => {
  it('is editable with the primary key present, keyColumns as result names', () => {
    expect(decideEditability([col('id', t('id')), col('name', t('name'))], keyed(['id']), 'off')).toEqual({
      editable: { table: people, keyColumns: ['id'] },
      notEditableReason: null,
    });
  });

  it('maps aliased key columns to their result names', () => {
    const columns = [col('pk', t('id')), col('n', t('name'))];
    expect(decideEditability(columns, keyed(['id']), 'confirmWrites').editable).toEqual({
      table: people,
      keyColumns: ['pk'],
    });
  });

  it('maps a composite key in key order', () => {
    const columns = [col('b', t('b')), col('x', t('x')), col('a', t('a'))];
    expect(decideEditability(columns, keyed(['a', 'b']), 'off').editable?.keyColumns).toEqual(['a', 'b']);
  });

  it('maps a key to the first of duplicated source columns', () => {
    const columns = [col('id', t('id')), col('id2', t('id')), col('name', t('name'))];
    expect(decideEditability(columns, keyed(['id']), 'off')).toEqual({
      editable: { table: people, keyColumns: ['id'] },
      notEditableReason: null,
    });
  });

  it('reports noKeyColumns when a key column is missing', () => {
    expect(decideEditability([col('name', t('name'))], keyed(['id']), 'off')).toEqual({
      editable: null,
      notEditableReason: 'noKeyColumns',
    });
  });

  it('reports noKeyColumns when the table has no usable key', () => {
    // keyColumns() already falls back to the first all-NOT-NULL unique key and returns null for nullable ones.
    expect(decideEditability([col('id', t('id'))], keyed(null), 'off').notEditableReason).toBe(
      'noKeyColumns',
    );
  });

  it('is editable through a NOT NULL unique key', () => {
    expect(
      decideEditability([col('email', t('email'))], keyed(['email']), 'off').editable?.keyColumns,
    ).toEqual(['email']);
  });

  it('reports multipleTables, computedColumns and unknownSource from the columns', () => {
    expect(
      decideEditability([col('id', t('id')), col('t', t('t', 'posts'))], keyed(['id']), 'off')
        .notEditableReason,
    ).toBe('multipleTables');
    expect(decideEditability([col('id', t('id')), col('c')], keyed(['id']), 'off').notEditableReason).toBe(
      'computedColumns',
    );
    expect(decideEditability([col('c')], null, 'off').notEditableReason).toBe('unknownSource');
  });

  it('reports readOnly first, whatever the columns', () => {
    expect(decideEditability([col('c')], null, 'readOnly')).toEqual({
      editable: null,
      notEditableReason: 'readOnly',
    });
    expect(decideEditability([col('id', t('id'))], keyed(['id']), 'readOnly').notEditableReason).toBe(
      'readOnly',
    );
  });

  it('reports unknownSource when no key lookup is available for a single-table result', () => {
    expect(decideEditability([col('id', t('id'))], null, 'off').notEditableReason).toBe('unknownSource');
  });

  it('reports multipleTables for a joined statement', () => {
    expect(
      decideEditability([col('id', t('id')), col('id', t('id'))], keyed(['id']), 'off', { joined: true })
        .notEditableReason,
    ).toBe('multipleTables');
  });
});

describe('joinsSources', () => {
  it.each([
    'SELECT * FROM people',
    'SELECT id, name AS n FROM people WHERE id > 1 ORDER BY name',
    "SELECT id FROM people WHERE name IN (SELECT name FROM b, c) AND x = 'JOIN'",
    'SELECT id, count(*) FROM people GROUP BY id',
    'select "join" from people',
  ])('is false for %s', (sql) => {
    expect(joinsSources(sql, 'postgres')).toBe(false);
  });

  it.each([
    'SELECT * FROM people a JOIN people b ON a.id = b.id',
    'SELECT * FROM people a, people b',
    'select * from people natural left join posts',
    'SELECT id FROM people UNION SELECT id FROM people',
    'SELECT id FROM people EXCEPT SELECT id FROM people',
    'WITH x AS (SELECT 1) SELECT id FROM people',
    'SELECT a.id, b.name FROM people a STRAIGHT_JOIN people b ON b.id = a.parent_id',
  ])('is true for %s', (sql) => {
    expect(joinsSources(sql, 'postgres')).toBe(true);
  });
});

describe('fromRelation', () => {
  it.each([
    ['SELECT * FROM people', 'people'],
    ['SELECT id FROM public.people p WHERE id > 1', 'people'],
    ['SELECT id FROM "Pe""ople" ORDER BY id', 'Pe"ople'],
    ['select id from `shop`.`people` limit 5', 'people'],
    ['SELECT x FROM (SELECT 1 AS x) t', null],
    ['SELECT 1', null],
  ])('%s → %s', (sql, name) => {
    expect(fromRelation(sql, sql.includes('`') ? 'mysql' : 'postgres')).toBe(name);
  });
});

describe('decideEditability with the statement’s FROM relation', () => {
  it('is not editable when the statement reads another relation than the columns’ source (a view)', () => {
    expect(
      decideEditability([col('id', t('id')), col('name', t('name'))], keyed(['id']), 'off', { from: 'v' })
        .notEditableReason,
    ).toBe('unknownSource');
  });

  it('is editable when the FROM relation is the source table, in any case', () => {
    expect(
      decideEditability([col('id', t('id'))], keyed(['id']), 'off', { from: 'PEOPLE' }).notEditableReason,
    ).toBeNull();
  });

  it('is not editable when the FROM relation is not a plain table name', () => {
    expect(
      decideEditability([col('id', t('id'))], keyed(['id']), 'off', { from: null }).notEditableReason,
    ).toBe('unknownSource');
  });
});
