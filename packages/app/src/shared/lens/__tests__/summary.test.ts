import type { CodeRunEvent } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { analyse, type QueryEvent } from '../analyse';
import { summaryParts } from '../summary';

// Query-lens design §3.1 "Summary line": locale keys and their values, which the Queries tab and the status line
// render (`14 queries · 9 duplicates (N+1 on posts) · 1 slow · 63 ms`).

function query(sql: string, bindings: QueryEvent['bindings'], timeMs: number, line = 1): QueryEvent {
  return {
    type: 'query',
    sql,
    bindings,
    timeMs,
    connection: 'mysql',
    driver: 'mysql',
    origin: { file: 'code://users', line },
    scratchpadLine: line,
  };
}

const POSTS = 'select * from `posts` where `posts`.`user_id` = ? and `posts`.`user_id` is not null';
const COMMENTS =
  'select * from `comments` where `comments`.`post_id` = ? and `comments`.`post_id` is not null';

const lazy = (sql: string, ids: number[], timeMs = 1, line = 1): QueryEvent[] =>
  ids.map((id) => query(sql, [id], timeMs, line));

describe('summaryParts', () => {
  it("gives the spec's first example: 14 queries · 9 duplicates (N+1 on posts) · 1 slow · 63 ms", () => {
    const events: CodeRunEvent[] = [
      query('select * from `users`', [], 3),
      ...lazy(POSTS, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
      query('select count(*) as aggregate from `users` where `status` = ?', ['active'], 40, 2),
      query('select * from `orders` where `user_id` = ?', [1], 5, 3),
      query('select * from `settings` limit 1', [], 5, 4),
    ];
    expect(summaryParts(analyse(events, { slowMs: 30 }))).toEqual([
      { key: 'code.lens.summary.queries', params: { n: 14 } },
      { key: 'code.lens.summary.duplicatesN1', params: { n: 9, tables: 'posts' } },
      { key: 'code.lens.summary.slow', params: { n: 1 } },
      { key: 'code.lens.summary.time', params: { ms: 63 } },
    ]);
  });

  it("gives the spec's second example, C7's N+1 run: 4 queries · 2 duplicates (N+1 on posts) · 2 ms", () => {
    const events = [query('select * from `users`', [], 0.5), ...lazy(POSTS, [1, 2, 3], 0.5)];
    expect(summaryParts(analyse(events, { slowMs: 100 }))).toEqual([
      { key: 'code.lens.summary.queries', params: { n: 4 } },
      { key: 'code.lens.summary.duplicatesN1', params: { n: 2, tables: 'posts' } },
      { key: 'code.lens.summary.time', params: { ms: 2 } },
    ]);
  });

  it('shows only the count and the time for a clean run', () => {
    expect(summaryParts(analyse([query('select * from `users`', [], 1.42)], { slowMs: 100 }))).toEqual([
      { key: 'code.lens.summary.queries', params: { n: 1 } },
      { key: 'code.lens.summary.time', params: { ms: 1.42 } },
    ]);
  });

  it('shows plain duplicates when there is no N+1 group', () => {
    const events = lazy(POSTS, [1, 1]);
    expect(summaryParts(analyse(events, { slowMs: 100 }))[1]).toEqual({
      key: 'code.lens.summary.duplicates',
      params: { n: 1 },
    });
  });

  it("lists every group's table once, in group order", () => {
    const events = [
      ...lazy(COMMENTS, [1, 2, 3]),
      ...lazy(POSTS, [1, 2, 3], 1, 2),
      ...lazy(POSTS, [4, 5, 6], 1, 3),
    ];
    expect(summaryParts(analyse(events, { slowMs: 100 }))[1]).toEqual({
      key: 'code.lens.summary.duplicatesN1',
      params: { n: 7, tables: 'comments, posts' },
    });
  });

  it('leaves out a group without a table, and says plain duplicates when no group has one', () => {
    const tableless = lazy('select ? as `n`', [1, 2, 3]);
    expect(summaryParts(analyse(tableless, { slowMs: 100 }))[1]).toEqual({
      key: 'code.lens.summary.duplicates',
      params: { n: 2 },
    });
    expect(summaryParts(analyse([...tableless, ...lazy(POSTS, [1, 2, 3])], { slowMs: 100 }))[1]).toEqual({
      key: 'code.lens.summary.duplicatesN1',
      params: { n: 4, tables: 'posts' },
    });
  });

  it('reads 1000+ after the query cap', () => {
    const events: CodeRunEvent[] = [
      ...Array.from({ length: 1000 }, (_, i) =>
        query(`select * from \`users\` limit 1 offset ${i}`, [], 0.01),
      ),
      { type: 'status', code: 'truncated', detail: 'queries' },
    ];
    expect(summaryParts(analyse(events, { slowMs: 100 }))[0]).toEqual({
      key: 'code.lens.summary.queries',
      params: { n: '1000+' },
    });
  });
});
