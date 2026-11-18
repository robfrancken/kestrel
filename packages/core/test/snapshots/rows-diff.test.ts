import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  CAPTURE_REDACTED,
  ROWS_DIFF_MAX_BYTES,
  ROWS_DIFF_ROWS_MAX,
  ROWS_DIFF_TABLES_MAX,
  RowsDiffSchema,
  type CellValue,
} from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { diffRows } from '#core/snapshots/rows/diff';
import { MANIFEST, tableFile, type RowsManifest } from '#core/snapshots/rows/manifest';

// Capture and snapshot design §14 (WP 13.19b): the step diff, a merge of two rows snapshots' key-ordered files table
// by table. Inserted, updated (each changed column, old and new) and deleted rows by primary key; a keyless table by
// its count; at most 50 tables, 100 rows a table and 1 MB of JSON, values cut at 1 KiB, and what was left out counted;
// secret columns read [redacted] wherever they show; a table one snapshot didn't read, whose key changed, or whose
// file isn't in key order is counted as left out, never shown wrong.

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Table {
  name: string;
  schema?: string | null;
  key: string[] | null;
  /** The key columns' types: integer each, unless named. */
  keyTypes?: string[];
  columns?: string[];
  rows?: CellValue[][];
  /** A keyless table's count. */
  count?: number;
  read?: boolean;
}

/** A rows snapshot's folder, as the snapshot writes one. */
function snapshot(tables: Table[], more = 0): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-rows-')));
  dirs.push(dir);
  const manifest: RowsManifest = {
    version: 2,
    tables: tables.map((table, n) => {
      const read = table.read ?? true;
      const file = table.key !== null && read ? n : null;
      if (file !== null) {
        const lines = [table.columns ?? [], ...(table.rows ?? [])].map((line) => JSON.stringify(line));
        writeFileSync(path.join(dir, tableFile(file)), `${lines.join('\n')}\n`);
      }
      return {
        schema: table.schema ?? null,
        name: table.name,
        key: table.key,
        keyTypes: table.key === null ? null : (table.keyTypes ?? table.key.map(() => 'integer')),
        file,
        rows: table.count ?? table.rows?.length ?? 0,
        read,
      };
    }),
    more,
  };
  writeFileSync(path.join(dir, MANIFEST), JSON.stringify(manifest));
  return dir;
}

const diff = (before: string, after: string) =>
  diffRows(before, after, {
    id: '0192f3a4-7b2c-4d4e-8f90-00000000d1ff',
    signal: new AbortController().signal,
  });

const orders = (rows: CellValue[][]): Table => ({
  name: 'orders',
  key: ['id'],
  columns: ['id', 'status', 'total'],
  rows,
});
const unchanged: Table = { name: 'items', key: ['id'], columns: ['id'], rows: [[1], [2]] };

describe('the step diff', () => {
  it('lists inserted, updated and deleted rows by key, and only the tables that changed', async () => {
    const before = snapshot([
      orders([
        [1, 'paid', 10],
        [2, 'paid', 20],
        [3, 'paid', 30],
      ]),
      unchanged,
    ]);
    const after = snapshot([
      orders([
        [1, 'refunded', 10],
        [3, 'paid', 30],
        [4, 'pending', 40],
      ]),
      unchanged,
    ]);
    const result = await diff(before, after);
    expect(result).toEqual({
      id: '0192f3a4-7b2c-4d4e-8f90-00000000d1ff',
      tables: [
        {
          name: 'orders',
          inserted: [{ id: 4, status: 'pending', total: 40 }],
          updated: [{ key: { id: 1 }, changes: { status: { from: 'paid', to: 'refunded' } } }],
          deleted: [{ id: 2, status: 'paid', total: 20 }],
          omitted: 0,
          keyless: false,
        },
      ],
      omittedTables: 0,
    });
    expect(RowsDiffSchema.safeParse(result).success).toBe(true);
  });

  it('shows secret columns as [redacted] in rows, keys and changes, and still sees that they changed', async () => {
    const users = (rows: CellValue[][]): Table => ({
      name: 'users',
      key: ['id'],
      columns: ['id', 'email', 'remember_token', 'password'],
      rows,
    });
    const sessions = (rows: CellValue[][]): Table => ({
      name: 'sessions',
      key: ['token'],
      columns: ['token', 'user_id'],
      rows,
    });
    const before = snapshot([
      users([
        [1, 'a@example.test', 'tok-1', 'hash-1'],
        [2, 'b@example.test', 'tok-2', 'hash-2'],
      ]),
      sessions([['s-1', 1]]),
    ]);
    const after = snapshot([
      users([
        [1, 'a@example.test', 'tok-NEW', 'hash-1'],
        [3, 'c@example.test', null, 'hash-3'],
      ]),
      sessions([['s-1', 3]]),
    ]);
    const result = await diff(before, after);
    const [sessionsDiff, usersDiff] = result.tables;
    expect(usersDiff).toMatchObject({
      inserted: [
        { id: 3, email: 'c@example.test', remember_token: CAPTURE_REDACTED, password: CAPTURE_REDACTED },
      ],
      updated: [
        { key: { id: 1 }, changes: { remember_token: { from: CAPTURE_REDACTED, to: CAPTURE_REDACTED } } },
      ],
      deleted: [{ id: 2, remember_token: CAPTURE_REDACTED, password: CAPTURE_REDACTED }],
    });
    expect(sessionsDiff).toMatchObject({
      name: 'sessions',
      updated: [{ key: { token: CAPTURE_REDACTED }, changes: { user_id: { from: 1, to: 3 } } }],
    });
    expect(JSON.stringify(result)).not.toMatch(/tok-|hash-|s-1/);
  });

  it('gives a keyless table its count only', async () => {
    const before = snapshot([
      { name: 'audit_log', key: null, count: 5 },
      { name: 'visits', key: null, count: 9 },
    ]);
    const after = snapshot([
      { name: 'audit_log', key: null, count: 7 },
      { name: 'visits', key: null, count: 9 },
    ]);
    expect((await diff(before, after)).tables).toEqual([
      { name: 'audit_log', inserted: [], updated: [], deleted: [], omitted: 2, keyless: true },
    ]);
  });

  it('keeps 100 rows a table and 50 tables, counting the rest', async () => {
    const rows = Array.from({ length: 150 }, (_, n): CellValue[] => [n + 1, 'paid', n]);
    const many = (count: number, withRows: boolean) =>
      Array.from({ length: count }, (_, n): Table => ({
        name: `t${String(n).padStart(2, '0')}`,
        key: ['id'],
        columns: ['id'],
        rows: withRows ? [[1]] : [],
      }));
    const before = snapshot([orders([]), ...many(60, false)]);
    const after = snapshot([orders(rows), ...many(60, true)]);
    const result = await diff(before, after);
    expect(result.tables).toHaveLength(ROWS_DIFF_TABLES_MAX);
    expect(result.omittedTables).toBe(61 - ROWS_DIFF_TABLES_MAX);
    const first = result.tables.find((table) => table.name === 'orders');
    expect(first?.inserted).toHaveLength(ROWS_DIFF_ROWS_MAX);
    expect(first?.omitted).toBe(50);
  });

  it('cuts values at 1 KiB and stays within 1 MB of JSON, counting what didn’t fit', async () => {
    // 30 tables of 20 rows, each row ten values just past 1 KiB: about 11 KB a row once cut, so 1 MB holds ~90.
    const wide = Array.from({ length: 10 }, (_, n) => `c${n}`);
    const tables = (withRows: boolean) =>
      Array.from({ length: 30 }, (_, t): Table => ({
        name: `wide${String(t).padStart(2, '0')}`,
        key: ['id'],
        columns: ['id', ...wide],
        rows: withRows
          ? Array.from({ length: 20 }, (_, r): CellValue[] => [r, ...wide.map(() => 'x'.repeat(1100))])
          : [],
      }));
    const result = await diff(snapshot(tables(false)), snapshot(tables(true)));
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(ROWS_DIFF_MAX_BYTES);
    expect(RowsDiffSchema.safeParse(result).success).toBe(true);
    const [first] = result.tables;
    expect(first?.inserted[0]?.['c0']).toMatchObject({ $t: 'large', kind: 'text', size: 1100 });
    const shown = result.tables.reduce((n, table) => n + table.inserted.length, 0);
    const omitted = result.tables.reduce((n, table) => n + table.omitted, 0);
    expect(shown).toBeGreaterThan(0);
    expect(omitted).toBeGreaterThan(0);
    expect(shown + omitted + result.omittedTables * 20).toBe(30 * 20);
  });

  it('counts a table as left out when a snapshot didn’t read it, its key changed, or its file is out of order', async () => {
    const before = snapshot(
      [
        { ...unchanged, name: 'unread', read: false },
        { ...unchanged, name: 'rekeyed' },
        { ...unchanged, name: 'shuffled' },
      ],
      2,
    );
    const after = snapshot(
      [
        { ...unchanged, name: 'unread', rows: [[1], [2], [3]] },
        { ...unchanged, name: 'rekeyed', key: ['id', 'id'], rows: [[1], [3]] },
        { ...unchanged, name: 'shuffled', rows: [[3], [1], [2]] },
      ],
      1,
    );
    const result = await diff(before, after);
    expect(result.tables).toEqual([]);
    expect(result.omittedTables).toBe(3 + 2);
  });

  it('shows a new table’s rows as inserted, a dropped one’s as deleted, and an added column in its changes', async () => {
    const before = snapshot([
      { name: 'legacy', key: ['id'], columns: ['id'], rows: [[7]] },
      { name: 'notes', key: ['id'], columns: ['id', 'body'], rows: [[1, 'a']] },
    ]);
    const after = snapshot([
      { name: 'fresh', key: ['id'], columns: ['id', '__proto__'], rows: [[1, 'x']] },
      { name: 'notes', key: ['id'], columns: ['id', 'body', 'pinned'], rows: [[1, 'a', true]] },
    ]);
    const result = await diff(before, after);
    const byName = Object.fromEntries(result.tables.map((table) => [table.name, table]));
    expect(byName['legacy']?.deleted).toEqual([{ id: 7 }]);
    const inserted = byName['fresh']?.inserted[0];
    expect(Object.hasOwn(inserted ?? {}, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(inserted)).toBe(Object.prototype);
    expect(byName['notes']?.updated).toEqual([
      { key: { id: 1 }, changes: { pinned: { from: null, to: true } } },
    ]);
  });

  it('names a table in another Postgres schema with it, and public tables alone', async () => {
    const before = snapshot([
      { name: 'orders', schema: 'public', key: ['id'], columns: ['id'], rows: [] },
      { name: 'orders', schema: 'billing', key: ['id'], columns: ['id'], rows: [] },
    ]);
    const after = snapshot([
      { name: 'orders', schema: 'public', key: ['id'], columns: ['id'], rows: [[1]] },
      { name: 'orders', schema: 'billing', key: ['id'], columns: ['id'], rows: [[2]] },
    ]);
    expect((await diff(before, after)).tables.map((table) => table.name).sort()).toEqual([
      'billing.orders',
      'orders',
    ]);
  });

  it('counts a table whose key changed type as left out, not every row deleted and inserted', async () => {
    const before = snapshot([{ ...unchanged, name: 'codes', keyTypes: ['integer'] }]);
    const after = snapshot([{ ...unchanged, name: 'codes', keyTypes: ['text'], rows: [['1'], ['2']] }]);
    const result = await diff(before, after);
    expect(result.tables).toEqual([]);
    expect(result.omittedTables).toBe(1);
  });

  it('leaves out a table or a column whose name is past 256 characters, and still diffs the rest', async () => {
    const long = 'x'.repeat(300);
    const before = snapshot([
      { ...unchanged, name: long },
      { name: 'wide', key: ['id'], columns: ['id', long], rows: [] },
      orders([]),
    ]);
    const after = snapshot([
      { ...unchanged, name: long, rows: [[1], [2], [3]] },
      { name: 'wide', key: ['id'], columns: ['id', long], rows: [[1, 'v']] },
      orders([[1, 'paid', 10]]),
    ]);
    const result = await diff(before, after);
    expect(result.tables.map((table) => table.name)).toEqual(['orders']);
    expect(result.omittedTables).toBe(2);
    expect(RowsDiffSchema.safeParse(result).success).toBe(true);
  });

  it('keeps Postgres tables apart by schema and name, a dotted name in public included', async () => {
    const before = snapshot([
      { name: 'billing.orders', schema: 'public', key: ['id'], columns: ['id'], rows: [] },
      { name: 'orders', schema: 'billing', key: ['id'], columns: ['id'], rows: [[5]] },
    ]);
    const after = snapshot([
      { name: 'billing.orders', schema: 'public', key: ['id'], columns: ['id'], rows: [[1]] },
      { name: 'orders', schema: 'billing', key: ['id'], columns: ['id'], rows: [[5]] },
    ]);
    const result = await diff(before, after);
    expect(result.tables.map((table) => [table.name, table.inserted, table.deleted])).toEqual([
      ['public.billing.orders', [{ id: 1 }], []],
    ]);
  });

  it('refuses a folder that isn’t a rows snapshot', async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-rows-')));
    dirs.push(dir);
    mkdirSync(path.join(dir, 'x'));
    writeFileSync(path.join(dir, MANIFEST), '{"version":3}');
    await expect(diff(dir, dir)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
