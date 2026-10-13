import { describe, expect, it } from 'vitest';

import { BIG_ROWS, BIG_TABLE, ensurePostgresBig, WIDE_RESULT_SQL } from '../datasets/postgres-big.ts';
import { ensureSqliteSmall, SMALL_ROWS, SMALL_TABLE } from '../datasets/sqlite-small.ts';
import type { QueryFn } from '../datasets/types.ts';

/** A fake server that understands just the statements the generators send. */
function fakePostgres(initialRows: number | null) {
  let rows = initialRows;
  const sent: string[] = [];
  const query: QueryFn = (sql) => {
    sent.push(sql);
    if (/to_regclass/.test(sql)) return Promise.resolve([[rows !== null]]);
    if (/^SELECT count\(\*\)/i.test(sql)) return Promise.resolve([[String(rows)]]); // bigint arrives as text
    if (/^DROP TABLE/i.test(sql)) rows = null;
    if (/^CREATE TABLE/i.test(sql)) rows = BIG_ROWS;
    return Promise.resolve([]);
  };
  return { query, sent };
}

describe('ensurePostgresBig', () => {
  it('creates suite_perf_big with 1,000,000 rows server-side, in one statement', async () => {
    const server = fakePostgres(null);
    expect(await ensurePostgresBig(server.query)).toBe('created');
    const create = server.sent.find((sql) => /^CREATE TABLE/i.test(sql)) ?? '';
    expect(create).toContain(BIG_TABLE);
    expect(create).toMatch(/generate_series\(1, 1000000\)/);
    expect(server.sent.some((sql) => /INSERT/i.test(sql))).toBe(false);
    expect(server.sent.some((sql) => /PRIMARY KEY/i.test(sql))).toBe(true);
    expect(server.sent.some((sql) => /^ANALYZE/i.test(sql))).toBe(true);
  });

  it('has 10 columns', async () => {
    const server = fakePostgres(null);
    await ensurePostgresBig(server.query);
    const create = server.sent.find((sql) => /^CREATE TABLE/i.test(sql)) ?? '';
    expect(create.match(/\bAS c\d+\b|\bAS id\b/g)).toHaveLength(10);
  });

  it('does nothing when the table is already there with every row', async () => {
    const server = fakePostgres(BIG_ROWS);
    expect(await ensurePostgresBig(server.query)).toBe('present');
    expect(server.sent.filter((sql) => /^(CREATE|DROP|ANALYZE|ALTER)/i.test(sql))).toEqual([]);
  });

  it('rebuilds a table with the wrong row count', async () => {
    const server = fakePostgres(12);
    expect(await ensurePostgresBig(server.query)).toBe('created');
    expect(server.sent.some((sql) => /^DROP TABLE suite_perf_big/i.test(sql))).toBe(true);
  });

  it('names everything with the suite_perf_ prefix', () => {
    expect(BIG_TABLE).toMatch(/^suite_perf_/);
    expect(SMALL_TABLE).toMatch(/^suite_perf_/);
  });
});

describe('WIDE_RESULT_SQL', () => {
  it('returns 1,000,000 rows × 20 columns from the server', () => {
    expect(WIDE_RESULT_SQL).toMatch(/generate_series\(1, 1000000\)/);
    expect(WIDE_RESULT_SQL.match(/\bAS c\d+\b/g)).toHaveLength(20);
  });
});

describe('ensureSqliteSmall', () => {
  function fakeSqlite(initialRows: number | null) {
    let rows = initialRows;
    const sent: string[] = [];
    const query: QueryFn = (sql) => {
      sent.push(sql);
      if (/^CREATE TABLE IF NOT EXISTS/i.test(sql)) rows ??= 0;
      if (/^SELECT count\(\*\)/i.test(sql)) return Promise.resolve([[rows]]);
      if (/^INSERT/i.test(sql)) rows = SMALL_ROWS;
      return Promise.resolve([]);
    };
    return { query, sent };
  }

  it('creates and fills the table once', async () => {
    const db = fakeSqlite(null);
    expect(await ensureSqliteSmall(db.query)).toBe('created');
    expect(db.sent.find((sql) => /^INSERT/i.test(sql))).toMatch(/WITH RECURSIVE/i);
  });

  it('does nothing the second time', async () => {
    const db = fakeSqlite(SMALL_ROWS);
    expect(await ensureSqliteSmall(db.query)).toBe('present');
    expect(db.sent.some((sql) => /^INSERT/i.test(sql))).toBe(false);
  });
});
