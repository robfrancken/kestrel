import { describe, expect, it } from 'vitest';

import { twoFiles } from './sqlite-files';

// The review of #192 on real SQLite files: a rebuild recreates the whole table from the structure the compare saw, so
// diff.apply must refuse a target whose columns, indexes or triggers changed since, whichever kinds the diff compared;
// and a rebuild that fails part-way leaves only what was committed before it.

const targetChanged = { code: 'INVALID_INPUT', data: { reason: 'targetChanged' } };

describe('targetChanged before a SQLite rebuild', () => {
  it('refuses when a column was added after a constraints-only compare, and keeps its data', async () => {
    const files = await twoFiles(
      ['CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT, CHECK (length(body) < 100))'],
      ['CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)'],
    );
    const diff = await files.compare({ kinds: ['table', 'constraint'] });
    expect(diff.items.map((i) => `${i.kind}:${i.change}`)).toEqual(['table:changed', 'constraint:added']);
    await files.run('dst', [
      'ALTER TABLE notes ADD COLUMN extra TEXT',
      "INSERT INTO notes (body, extra) VALUES ('a', 'keep me')",
    ]);
    await expect(files.apply(diff)).rejects.toMatchObject(targetChanged);
    expect(await files.rows('dst', 'SELECT extra FROM notes')).toEqual([['keep me']]);
  });

  it('refuses when an index and a trigger were added after a columns-only compare, and keeps both', async () => {
    const files = await twoFiles(
      ['CREATE TABLE notes (id INTEGER PRIMARY KEY, body INTEGER)'],
      ['CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)'],
    );
    const diff = await files.compare({ kinds: ['table', 'column'] });
    expect(diff.items.map((i) => `${i.kind}:${i.change}:${i.name}`)).toEqual([
      'table:changed:notes',
      'column:changed:body',
    ]);
    await files.run('dst', ['CREATE INDEX notes_body_idx ON notes (body)']);
    await expect(files.apply(diff)).rejects.toMatchObject(targetChanged);
    await files.run('dst', [
      'DROP INDEX notes_body_idx',
      'CREATE TRIGGER notes_t AFTER INSERT ON notes BEGIN SELECT 1; END',
    ]);
    await expect(files.apply(diff)).rejects.toMatchObject(targetChanged);
    expect(await files.rows('dst', "SELECT name FROM sqlite_schema WHERE type = 'trigger'")).toEqual([
      ['notes_t'],
    ]);
  });
});

describe('a SQLite rebuild that fails part-way', () => {
  it('reports only the statements that stayed applied, and leaves the failed table as it was', async () => {
    const files = await twoFiles(
      [
        'CREATE TABLE a_items (id INTEGER PRIMARY KEY, note TEXT)',
        'CREATE TABLE b_items (id INTEGER PRIMARY KEY, qty INTEGER, CHECK (qty >= 0))',
      ],
      [
        'CREATE TABLE a_items (id INTEGER PRIMARY KEY)',
        'CREATE TABLE b_items (id INTEGER PRIMARY KEY, qty INTEGER)',
        'INSERT INTO b_items (qty) VALUES (-1)',
      ],
    );
    const diff = await files.compare();
    const script = await files.script(diff);
    // a_items gains a column in one statement; b_items is rebuilt for its check, whose copy of the row fails.
    expect(script.statements[0]).toMatch(/^ALTER TABLE "?a_items"? ADD COLUMN/);
    await expect(files.apply(diff)).rejects.toMatchObject({ data: { executedStatements: 1 } });
    expect(await files.rows('dst', 'SELECT qty FROM b_items')).toEqual([[-1]]);
    expect(await files.rows('dst', "SELECT name FROM pragma_table_info('a_items') ORDER BY cid")).toEqual([
      ['id'],
      ['note'],
    ]);
  });
});
