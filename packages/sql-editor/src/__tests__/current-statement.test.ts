import { MariaSQL, MySQL, PostgreSQL, SQLite, StandardSQL } from '@codemirror/lang-sql';
import { EditorState } from '@codemirror/state';
import * as sqlTools from '@suite/sql-tools';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { currentStatementRange, flushCurrentStatement } from '../cm/current-statement';
import { dialectFor } from '../cm/dialects';
import { StatementIndex } from '../cm/statement-index';
import { mountEditor } from './helpers';

vi.mock('@suite/sql-tools', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@suite/sql-tools')>();
  return { ...actual, splitStatements: vi.fn(actual.splitStatements) };
});

const split = vi.mocked(sqlTools.splitStatements);

describe('dialects', () => {
  it('maps every dialect id as WP 1.10 item 2 says', () => {
    expect(dialectFor('postgres')).toBe(PostgreSQL);
    expect(dialectFor('mysql')).toBe(MySQL);
    expect(dialectFor('mariadb')).toBe(MariaSQL);
    expect(dialectFor('sqlite')).toBe(SQLite);
    expect(dialectFor('generic')).toBe(StandardSQL);
  });
});

describe('current statement', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
  });

  const SQL = 'SELECT 1;\n\n-- note\nSELECT 2\n  FROM t;\n\nSELECT 3;';
  const at = async (offset: number): Promise<string | null> => {
    const { view } = await mountEditor({ modelValue: SQL });
    view.dispatch({ selection: { anchor: offset } });
    await vi.advanceTimersByTimeAsync(100);
    const range = currentStatementRange(view.state);
    return range ? view.state.sliceDoc(range.from, range.to) : null;
  };

  it('highlights the statement at the cursor after a short debounce', async () => {
    const { view } = await mountEditor({ modelValue: SQL });
    view.dispatch({ selection: { anchor: SQL.indexOf('FROM') } });
    await vi.advanceTimersByTimeAsync(100);
    expect(currentStatementRange(view.state)).toEqual({
      from: SQL.indexOf('SELECT 2'),
      to: SQL.indexOf('FROM t') + 'FROM t'.length,
    });
    expect(view.contentDOM.querySelector('.cm-current-statement')).not.toBeNull();
  });

  it('follows statementAt at the start and end of a statement', async () => {
    expect(await at(0)).toBe('SELECT 1');
    expect(await at(SQL.indexOf(';') + 1)).toBe('SELECT 1');
    expect(await at(SQL.indexOf('SELECT 2'))).toBe('SELECT 2\n  FROM t');
  });

  it('follows statementAt in a comment and on a blank line between statements', async () => {
    expect(await at(SQL.indexOf('-- note') + 3)).toBeNull();
    expect(await at(SQL.indexOf('\n\n') + 1)).toBeNull();
  });

  it('shows nothing until the debounce has passed', async () => {
    const { view } = await mountEditor({ modelValue: SQL });
    view.dispatch({ selection: { anchor: SQL.indexOf('SELECT 3') } });
    await vi.advanceTimersByTimeAsync(20);
    expect(currentStatementRange(view.state)?.from).not.toBe(SQL.indexOf('SELECT 3'));
    await vi.advanceTimersByTimeAsync(100);
    expect(currentStatementRange(view.state)?.from).toBe(SQL.indexOf('SELECT 3'));
  });

  it('indexes a large document in steps instead of one long split', async () => {
    const big = Array.from({ length: 6000 }, (_, i) => `SELECT ${i} FROM t${i};\n`).join('');
    split.mockClear();
    const { view } = await mountEditor({ modelValue: big });
    const target = big.indexOf('SELECT 5999');
    view.dispatch({ selection: { anchor: target } });
    await vi.advanceTimersByTimeAsync(2000);
    expect(currentStatementRange(view.state)?.from).toBe(target);
    expect(Math.max(...split.mock.calls.map(([sql]) => sql.length))).toBeLessThan(big.length / 2);
  });

  it('can be flushed synchronously, as run events need', async () => {
    const { view } = await mountEditor({ modelValue: SQL });
    view.dispatch({ selection: { anchor: SQL.indexOf('SELECT 3') } });
    flushCurrentStatement(view);
    expect(currentStatementRange(view.state)?.from).toBe(SQL.indexOf('SELECT 3'));
  });
});

describe('StatementIndex (incremental recompute)', () => {
  const statement = (i: number): string => `SELECT ${i}, 'text ${i}' FROM t${i} WHERE id = ${i};\n`;
  const big = Array.from({ length: 5000 }, (_, i) => statement(i)).join('');

  it('rescans only near the edit in a large document', () => {
    const index = new StatementIndex('postgres');
    let state = EditorState.create({ doc: big });
    index.sync(state.doc, null);
    const edit = big.indexOf('SELECT 4000');
    const tr = state.update({ changes: { from: edit + 7, insert: '42 + ' } });
    state = tr.state;
    split.mockClear();
    index.sync(state.doc, tr.changes);
    const scanned = split.mock.calls.reduce((sum, [sql]) => sum + sql.length, 0);
    expect(scanned).toBeGreaterThan(0);
    expect(scanned).toBeLessThan(1000);
    expect(index.statementAt(state.doc, edit + 3)?.text).toBe(
      "SELECT 42 + 4000, 'text 4000' FROM t4000 WHERE id = 4000",
    );
  });

  it('stays correct when an edit opens a string that swallows later statements', () => {
    const index = new StatementIndex('postgres');
    let state = EditorState.create({ doc: big });
    index.sync(state.doc, null);
    const edit = big.indexOf('SELECT 10,');
    const tr = state.update({ changes: { from: edit, insert: "'" } });
    state = tr.state;
    index.sync(state.doc, tr.changes);
    const text = state.doc.toString();
    expect(index.pieces().map((p) => [p.start, p.end])).toEqual(
      sqlTools.splitStatements(text, 'postgres').map((r) => [r.start, r.end]),
    );
  });

  it('matches a full split after many random edits', () => {
    const index = new StatementIndex('mysql', { incrementalFrom: 0 });
    let state = EditorState.create({ doc: big.slice(0, 20_000) });
    index.sync(state.doc, null);
    let seed = 7;
    const random = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    const inserts = [';', "'", '"', '`', '-- c\n', '/*', '*/', 'x', '\n', ''];
    for (let i = 0; i < 200; i++) {
      const from = random(state.doc.length);
      const to = Math.min(state.doc.length, from + random(5));
      const tr = state.update({ changes: { from, to, insert: inserts[random(inserts.length)] ?? '' } });
      state = tr.state;
      index.sync(state.doc, tr.changes);
      const expected = sqlTools.splitStatements(state.doc.toString(), 'mysql');
      expect(index.pieces().map((p) => [p.start, p.end])).toEqual(expected.map((r) => [r.start, r.end]));
    }
  });

  it('builds a large document in bounded steps that add up to a full split', () => {
    const index = new StatementIndex('postgres', { buildChunk: 10_000 });
    const doc = EditorState.create({ doc: big }).doc;
    split.mockClear();
    index.startBuild(doc);
    let steps = 0;
    while (index.building) {
      index.buildStep(0);
      steps++;
    }
    expect(steps).toBeGreaterThan(10);
    expect(Math.max(...split.mock.calls.map(([sql]) => sql.length))).toBeLessThan(20_000);
    expect(index.pieces().map((p) => [p.start, p.end])).toEqual(
      sqlTools.splitStatements(big, 'postgres').map((r) => [r.start, r.end]),
    );
  });

  it('finishes a pending build before applying later edits', () => {
    const index = new StatementIndex('postgres', { buildChunk: 10_000 });
    let state = EditorState.create({ doc: big });
    index.startBuild(state.doc);
    index.buildStep(0);
    const tr = state.update({ changes: { from: 5, insert: "'" } });
    state = tr.state;
    index.sync(state.doc, tr.changes);
    expect(index.building).toBe(false);
    expect(index.pieces().map((p) => [p.start, p.end])).toEqual(
      sqlTools.splitStatements(state.doc.toString(), 'postgres').map((r) => [r.start, r.end]),
    );
  });
});
