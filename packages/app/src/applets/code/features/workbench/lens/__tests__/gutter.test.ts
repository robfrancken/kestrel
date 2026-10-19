import { describe, expect, it } from 'vitest';

import { analyse, type QueryEvent } from '../analyse';
import { gutterMarks } from '../gutter';

// Query-lens design §3.1 "Editor gutter": a marker per scratchpad line that ran queries, a warning behind an N+1 group
// or a slow query.

function query(
  sql: string,
  bindings: QueryEvent['bindings'],
  line: number | null | undefined,
  timeMs = 1,
): QueryEvent {
  return {
    type: 'query',
    sql,
    bindings,
    timeMs,
    connection: 'mysql',
    driver: 'mysql',
    origin: line == null ? null : { file: 'code://users', line },
    scratchpadLine: line,
  };
}

const POSTS = 'select * from `posts` where `posts`.`user_id` = ? and `posts`.`user_id` is not null';

describe('gutterMarks', () => {
  it('counts the queries of each scratchpad line, warning behind an N+1 group', () => {
    const lens = analyse(
      [
        query('select * from `users`', [], 1),
        ...[1, 2, 3].map((id) => query(POSTS, [id], 1)),
        query('select * from `orders`', [], 2),
      ],
      { slowMs: 100 },
    );
    expect(gutterMarks(lens)).toEqual(
      new Map([
        [1, { count: 4, warn: true, queries: [0, 1, 2, 3] }],
        [2, { count: 1, warn: false, queries: [4] }],
      ]),
    );
  });

  it('warns behind a slow query', () => {
    const lens = analyse(
      [query('select * from `users`', [], 3, 1), query('select count(*) from `users`', [], 3, 100)],
      { slowMs: 100 },
    );
    expect(gutterMarks(lens).get(3)).toEqual({ count: 2, warn: true, queries: [0, 1] });
  });

  it("doesn't warn behind plain duplicates", () => {
    const lens = analyse([query(POSTS, [1], 4), query(POSTS, [1], 4)], { slowMs: 100 });
    expect(gutterMarks(lens).get(4)?.warn).toBe(false);
  });

  it('skips queries without a scratchpad line', () => {
    const lens = analyse(
      [
        query('select * from `cache`', [], null),
        query('select * from `jobs`', [], undefined),
        query(POSTS, [1], 6),
      ],
      { slowMs: 100 },
    );
    expect([...gutterMarks(lens).keys()]).toEqual([6]);
    expect(gutterMarks(lens).get(6)?.queries).toEqual([2]);
  });

  it('has no marks for events without the lens facts', () => {
    const bare: QueryEvent = { type: 'query', sql: 'select 1', bindings: [], timeMs: 1, connection: 'mysql' };
    expect(gutterMarks(analyse([bare, { ...bare }], { slowMs: 100 })).size).toBe(0);
  });
});
