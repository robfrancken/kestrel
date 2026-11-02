import { describe, expect, it } from 'vitest';

import { matches } from '../src/runtime/filters';
import { windowValue } from '../src/runtime/results';
import { uuidv7, seededRng } from '../src/runtime/random';
import {
  blankComments,
  parseMagic,
  parseSelectFrom,
  parseSelectList,
  sleepSeconds,
} from '../src/runtime/statements';
import { parseConnectionUrl } from '../src/runtime/urls';

// The runtime's pure helpers: what the mock understands in SQL text, URLs and filters.

describe('magic comments', () => {
  it('reads rows, delay, progress, error and notices', () => {
    expect(
      parseMagic(
        '-- mock:rows=12\n-- mock:delay=300\n-- mock:progress=50\n-- mock:error=TIMEOUT\n-- mock:notice=a b\n-- mock:notice=c',
      ),
    ).toEqual({
      rows: 12,
      delayMs: 300,
      progressMs: 50,
      error: 'TIMEOUT',
      notices: ['a b', 'c'],
      inlineParams: false,
    });
    expect(parseMagic('-- mock:error=BOGUS').error).toBe('QUERY_ERROR');
    expect(parseMagic('SELECT 1')).toEqual({
      rows: null,
      delayMs: null,
      progressMs: null,
      error: null,
      notices: [],
      inlineParams: false,
    });
    expect(parseMagic('-- mock:inline-params\nSELECT :a').inlineParams).toBe(true);
  });
});

describe('statement parsing', () => {
  it('blanks comments but keeps offsets and quoted text', () => {
    const sql = "SELECT '--not' /* x */ -- y\nFROM t";
    const blank = blankComments(sql);
    expect(blank).toHaveLength(sql.length);
    expect(blank).toContain("'--not'");
    expect(blank).not.toContain('x');
  });

  it('finds the table, columns, LIMIT and OFFSET of a SELECT', () => {
    expect(
      parseSelectFrom('SELECT id, "full name" FROM "public"."customers" WHERE x = 1 LIMIT 5 OFFSET 10'),
    ).toEqual({
      items: ['id', '"full name"'],
      table: ['public', 'customers'],
      tableAt: 28,
      limit: 5,
      offset: 10,
    });
    expect(parseSelectFrom('select * from `shop`.`orders` limit 20, 5')).toMatchObject({
      table: ['shop', 'orders'],
      limit: 5,
      offset: 20,
    });
    expect(parseSelectFrom('SELECT 1')).toBeNull();
  });

  it('reads literal select lists and sleeps', () => {
    expect(parseSelectList("SELECT 1, 'it''s' AS a, NULL, true AS b, now()")).toEqual([
      { name: '?column?', value: 1 },
      { name: 'a', value: "it's" },
      { name: '?column?', value: null },
      { name: 'b', value: true },
      { name: '?column?', value: 'now()' },
    ]);
    expect(sleepSeconds('SELECT pg_sleep(1.5)')).toBe(1.5);
    expect(sleepSeconds('SELECT SLEEP(2)')).toBe(2);
  });
});

describe('connection URLs', () => {
  it('reads sqlite URLs and Windows paths', () => {
    expect(parseConnectionUrl('sqlite:///var/data/app.db').draft).toEqual({
      engine: 'sqlite',
      file: '/var/data/app.db',
    });
    expect(parseConnectionUrl('C:\\data\\shop.sqlite3').draft).toEqual({
      engine: 'sqlite',
      file: 'C:\\data\\shop.sqlite3',
    });
  });

  it('defaults the port and keeps IPv6 hosts', () => {
    expect(parseConnectionUrl('mysql://root@[::1]/shop').draft).toMatchObject({
      engine: 'mysql',
      host: '::1',
      port: 3306,
      database: 'shop',
      user: 'root',
    });
  });

  it('rejects text that is neither a URL nor a path', () => {
    expect(() => parseConnectionUrl('hello')).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }) as Error,
    );
  });
});

describe('filters', () => {
  const row: Record<string, unknown> = { name: '50%_off', score: 30, active: true, note: null };
  const read = (column: string) => (row[column] ?? null) as never;
  const group = (items: never[], op: 'and' | 'or' = 'and') => ({
    type: 'group' as const,
    id: 'g',
    enabled: true,
    op,
    items,
  });
  const cond = (column: string, operator: string, value: unknown = null) =>
    ({ type: 'condition', id: 'c', enabled: true, column, operator, value }) as never;

  it('matches case-insensitively and literally', () => {
    expect(matches(group([cond('name', 'contains', '%_O')]), read)).toBe(true);
    expect(matches(group([cond('name', 'startsWith', '_')]), read)).toBe(false);
  });

  it('treats NULL like SQL does', () => {
    expect(matches(group([cond('note', 'neq', 'x')]), read)).toBe(false);
    expect(matches(group([cond('note', 'eq', null)]), read)).toBe(true);
  });

  it('combines groups and ignores what is disabled', () => {
    expect(matches(group([cond('score', 'gt', 50), cond('active', 'isTrue')], 'or'), read)).toBe(true);
    expect(matches(group([{ ...(cond('score', 'gt', 50) as object), enabled: false } as never]), read)).toBe(
      true,
    );
  });

  it('refuses raw SQL filters', () => {
    expect(() =>
      matches(
        group([
          {
            type: 'condition',
            id: 'r',
            enabled: true,
            column: null,
            operator: 'raw',
            value: null,
            rawSql: 'x',
          } as never,
        ]),
        read,
      ),
    ).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }) as Error);
  });
});

describe('ids', () => {
  it('makes UUIDv7 strings', () => {
    expect(uuidv7(Date.UTC(2026, 9, 2), seededRng(1))).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });
});

// Windows show values as the core's do (packages/core/src/runtime/results/values.ts): text and JSON over 256 KB as
// `large` previews, and full bytes as a `binary` preview of the first 64, or a `large` one over 256 KB.
describe('result windows', () => {
  const bytes = (size: number) => {
    let binary = '';
    for (let i = 0; i < size; i++) binary += String.fromCharCode(i % 256);
    return { $t: 'bytes' as const, base64: btoa(binary) };
  };
  const first = (count: number): string =>
    Array.from({ length: count }, (_, i) => i.toString(16).padStart(2, '0')).join('');

  it('shows bytes as a binary preview of their first 64 bytes', () => {
    expect(windowValue(bytes(3))).toEqual({ $t: 'binary', size: 3, hex: '000102' });
    expect(windowValue(bytes(10 * 1024))).toEqual({ $t: 'binary', size: 10 * 1024, hex: first(64) });
    expect(windowValue(bytes(256 * 1024))).toEqual({ $t: 'binary', size: 256 * 1024, hex: first(64) });
  });

  it('shows bytes over 256 KB as a large binary preview', () => {
    expect(windowValue(bytes(300 * 1024))).toEqual({
      $t: 'large',
      kind: 'binary',
      size: 300 * 1024,
      preview: first(64),
    });
  });

  it('leaves other values as they are, and shows text over 256 KB as a large preview', () => {
    expect(windowValue('short')).toBe('short');
    expect(windowValue({ $t: 'binary', size: 2048, hex: '00ff' })).toEqual({
      $t: 'binary',
      size: 2048,
      hex: '00ff',
    });
    expect(windowValue('x'.repeat(300 * 1024))).toMatchObject({
      $t: 'large',
      kind: 'text',
      size: 300 * 1024,
    });
  });
});
