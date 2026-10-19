import type { CodeRunEvent } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { analyse, type QueryEvent } from '../analyse';

// Query-lens design §3.1, §3.5 and the plan's Review Focus 1: duplicates, N+1 groups, slow queries, the counts.

const ORIGIN = { file: 'code://users', line: 1 };

/** A query from scratchpad line 1 on the `mysql` connection, as C6's loader reports it. */
function query(
  sql: string,
  bindings: QueryEvent['bindings'] = [],
  facts: Partial<QueryEvent> = {},
): QueryEvent {
  return {
    type: 'query',
    sql,
    bindings,
    timeMs: 0.5,
    connection: 'mysql',
    driver: 'mysql',
    database: 'shop',
    origin: ORIGIN,
    scratchpadLine: 1,
    rows: null,
    ...facts,
  };
}

const USERS = 'select * from `users`';
/** A lazy `$user->posts` load (hasMany), C7's canned N+1. */
const POSTS = 'select * from `posts` where `posts`.`user_id` = ? and `posts`.`user_id` is not null';
/** A lazy `$post->user` load (belongsTo). */
const OWNER = 'select * from `users` where `users`.`id` = ? limit 1';

const slowMs = 100;

describe('duplicates', () => {
  it('marks a query whose shape already ran, pointing at the first of that shape', () => {
    const lens = analyse(
      [
        query('select * from `users` where `id` = 1'),
        query('select * from `users` where `id` = 2'),
        query('select * from `users` where `id` = 3'),
      ],
      { slowMs },
    );
    expect(lens.queries.map((q) => q.duplicateOf)).toEqual([null, 0, 0]);
    expect(lens.queries.map((q) => q.exact)).toEqual([false, false, false]);
    expect(lens.counts.duplicates).toBe(2);
    expect(new Set(lens.queries.map((q) => q.key)).size).toBe(1);
  });

  it('is exact when the SQL and the values also match an earlier query', () => {
    const lens = analyse([query(POSTS, [1]), query(POSTS, [2]), query(POSTS, [1]), query(POSTS, ['1'])], {
      slowMs,
    });
    expect(lens.queries.map((q) => q.exact)).toEqual([false, false, true, false]);
  });

  it('keeps shapes apart per connection', () => {
    const lens = analyse([query(USERS), query(USERS, [], { connection: 'reporting' })], { slowMs });
    expect(lens.queries.map((q) => q.duplicateOf)).toEqual([null, null]);
    expect(lens.queries[0]?.key).not.toBe(lens.queries[1]?.key);
  });

  it('counts N+1 members as duplicates too', () => {
    const lens = analyse([query(USERS), ...[1, 2, 3].map((id) => query(POSTS, [id]))], { slowMs });
    expect(lens.counts.duplicates).toBe(2);
    expect(lens.queries.map((q) => q.duplicateOf)).toEqual([null, null, 1, 1]);
  });
});

describe('N+1 groups', () => {
  it('groups three SELECTs of one shape with different values from one origin, named after the table', () => {
    const lens = analyse([query(USERS), ...[1, 2, 3].map((id) => query(POSTS, [id]))], { slowMs });
    expect(lens.groups).toEqual([
      { id: 0, table: 'posts', members: [1, 2, 3], totalMs: 1.5, origin: ORIGIN, scratchpadLine: 1 },
    ]);
    expect(lens.queries.map((q) => q.groupId)).toEqual([null, 0, 0, 0]);
  });

  it('needs three: two are only duplicates', () => {
    const lens = analyse([query(POSTS, [1]), query(POSTS, [2])], { slowMs });
    expect(lens.groups).toEqual([]);
    expect(lens.queries.map((q) => q.duplicateOf)).toEqual([null, 0]);
  });

  it('needs at least two value sets: the same values three times are exact duplicates', () => {
    const lens = analyse([query(POSTS, [1]), query(POSTS, [1]), query(POSTS, [1])], { slowMs });
    expect(lens.groups).toEqual([]);
    expect(lens.queries.map((q) => [q.duplicateOf, q.exact])).toEqual([
      [null, false],
      [0, true],
      [0, true],
    ]);
  });

  it('is enough with two value sets among three', () => {
    const lens = analyse([query(POSTS, [1]), query(POSTS, [1]), query(POSTS, [2])], { slowMs });
    expect(lens.groups.map((g) => g.members)).toEqual([[0, 1, 2]]);
  });

  it('splits by origin: one group per origin, and none when no origin has three', () => {
    const model = { file: 'app/Models/User.php', line: 42 };
    const other = { file: 'app/Models/User.php', line: 57 };
    const split = analyse(
      [
        ...[1, 2, 3].map((id) => query(POSTS, [id])),
        ...[4, 5, 6].map((id) => query(POSTS, [id], { origin: model })),
        query(POSTS, [7], { origin: other }),
      ],
      { slowMs },
    );
    expect(split.groups.map((g) => [g.origin, g.members])).toEqual([
      [ORIGIN, [0, 1, 2]],
      [model, [3, 4, 5]],
    ]);
    expect(split.queries[6]?.groupId).toBeNull();
    expect(split.queries[6]?.duplicateOf).toBe(0);

    const scattered = analyse(
      [
        query(POSTS, [1]),
        query(POSTS, [2]),
        query(POSTS, [3], { origin: model }),
        query(POSTS, [4], { origin: model }),
      ],
      { slowMs },
    );
    expect(scattered.groups).toEqual([]);
  });

  it('groups queries without an origin together, missing and null alike', () => {
    const lens = analyse(
      [
        query(POSTS, [1], { origin: null }),
        query(POSTS, [2], { origin: undefined }),
        query(POSTS, [3], { origin: null }),
        query(POSTS, [4]),
      ],
      { slowMs },
    );
    expect(lens.groups).toEqual([
      { id: 0, table: 'posts', members: [0, 1, 2], totalMs: 1.5, origin: null, scratchpadLine: 1 },
    ]);
    expect(lens.queries[3]?.groupId).toBeNull();
  });

  it('flags belongsTo lazy loads, which use LIMIT 1', () => {
    const lens = analyse(
      [1, 2, 3].map((id) => query(OWNER, [id])),
      { slowMs },
    );
    expect(lens.groups.map((g) => [g.table, g.members])).toEqual([['users', [0, 1, 2]]]);
  });

  it('leaves out a shape with a LIMIT above 1: chunkById() pages are duplicates, not N+1', () => {
    const page = 'select * from `users` where `id` > ? order by `id` asc limit 100';
    const lens = analyse(
      [0, 100, 200].map((id) => query(page, [id])),
      { slowMs },
    );
    expect(lens.groups).toEqual([]);
    expect(lens.queries.map((q) => q.duplicateOf)).toEqual([null, 0, 0]);
  });

  it('keeps chunk() pages apart, as their OFFSETs differ', () => {
    const lens = analyse(
      [0, 100, 200].map((offset) =>
        query(`select * from \`users\` order by \`id\` asc limit 100 offset ${offset}`),
      ),
      { slowMs },
    );
    expect(lens.queries.map((q) => q.duplicateOf)).toEqual([null, null, null]);
    expect(lens.counts.duplicates).toBe(0);
  });

  it('counts insert loops as duplicates only: N+1 is for SELECTs', () => {
    const insert = 'insert into `posts` (`title`, `user_id`) values (?, ?)';
    const lens = analyse(
      [1, 2, 3].map((id) => query(insert, [`Post ${id}`, id], { rows: 1 })),
      { slowMs },
    );
    expect(lens.groups).toEqual([]);
    expect(lens.counts.duplicates).toBe(2);
    expect(lens.queries.map((q) => q.write)).toEqual([1, 2, 3].map(() => ({ operation: 'insert', rows: 1 })));
  });

  it('numbers groups in the order of their first member, with their time and scratchpad line', () => {
    const comments =
      'select * from `comments` where `comments`.`post_id` = ? and `comments`.`post_id` is not null';
    const lens = analyse(
      [
        query(comments, [1], { timeMs: 2, scratchpadLine: 3 }),
        query(POSTS, [1], { timeMs: 1, scratchpadLine: 4 }),
        query(comments, [2], { timeMs: 2, scratchpadLine: 3 }),
        query(POSTS, [2], { timeMs: 1, scratchpadLine: 5 }),
        query(comments, [3], { timeMs: 2.25, scratchpadLine: 3 }),
        query(POSTS, [3], { timeMs: 1, scratchpadLine: 6 }),
      ],
      { slowMs },
    );
    expect(lens.groups.map((g) => [g.id, g.table, g.members, g.totalMs, g.scratchpadLine])).toEqual([
      [0, 'comments', [0, 2, 4], 6.25, 3],
      [1, 'posts', [1, 3, 5], 3, 4],
    ]);
  });

  it("takes a group's scratchpad line from the first member that has one", () => {
    const lens = analyse(
      [
        query(POSTS, [1], { scratchpadLine: null }),
        query(POSTS, [2], { scratchpadLine: 7 }),
        query(POSTS, [3], { scratchpadLine: 8 }),
      ],
      { slowMs },
    );
    expect(lens.groups[0]?.scratchpadLine).toBe(7);
  });
});

describe('slow queries', () => {
  it('counts a query at exactly the threshold as slow, and one just under it as not', () => {
    const lens = analyse(
      [
        query(USERS, [], { timeMs: 100 }),
        query(POSTS, [1], { timeMs: 99.9 }),
        query(OWNER, [1], { timeMs: 250 }),
      ],
      { slowMs },
    );
    expect(lens.queries.map((q) => q.slow)).toEqual([true, false, true]);
    expect(lens.counts.slow).toBe(2);
    expect(lens.maxMs).toBe(250);
    expect(lens.counts.totalMs).toBeCloseTo(449.9);
  });

  it('follows the threshold it is given', () => {
    const events = [query(USERS, [], { timeMs: 40 })];
    expect(analyse(events, { slowMs: 30 }).counts.slow).toBe(1);
    expect(analyse(events, { slowMs: 50 }).counts.slow).toBe(0);
  });
});

describe('writes', () => {
  it("names a write's operation from its leading keyword, with its affected rows", () => {
    const lens = analyse(
      [
        query('select * from `users`'),
        query('update `users` set `name` = ? where `id` = ?', ['Linus', 1], { rows: 3 }),
        query('delete from `users` where `id` = ?', [1]),
        query('truncate table `sessions`', [], { rows: undefined }),
        query('create table `t` (`id` int)'),
        query('replace into `t` (`id`) values (?)', [1], { rows: 2 }),
        query('with `x` as (select 1) delete from `t`'),
        query('set names utf8mb4'),
        query('show tables'),
      ],
      { slowMs },
    );
    expect(lens.queries.map((q) => q.write)).toEqual([
      null,
      { operation: 'update', rows: 3 },
      { operation: 'delete', rows: null },
      { operation: 'truncate', rows: null },
      { operation: 'ddl', rows: null },
      { operation: 'insert', rows: 2 },
      { operation: 'delete', rows: null },
      { operation: 'other', rows: null },
      null,
    ]);
  });

  it("reads SQLite pragmas as the loader does: setting one is a write, reading one isn't", () => {
    const sqlite = { connection: 'sqlite', driver: 'sqlite' };
    const lens = analyse(
      [query('pragma foreign_keys = on', [], sqlite), query('pragma table_info("users")', [], sqlite)],
      { slowMs },
    );
    expect(lens.queries.map((q) => q.write)).toEqual([{ operation: 'other', rows: null }, null]);
  });
});

describe('the run as a whole', () => {
  it('reads only query events, numbering them in order, and sums their time', () => {
    const events: CodeRunEvent[] = [
      { type: 'output', stream: 'stdout', text: 'hi\n' },
      query(USERS, [], { timeMs: 1.25 }),
      { type: 'status', code: 'started', detail: '8.3.12' },
      query(POSTS, [1], { timeMs: 2 }),
      { type: 'result', node: { type: 'null' } },
    ];
    const lens = analyse(events, { slowMs });
    expect(lens.queries.map((q) => [q.index, q.event])).toEqual([
      [0, events[1]],
      [1, events[3]],
    ]);
    expect(lens.counts).toEqual({ queries: 2, duplicates: 0, slow: 0, totalMs: 3.25, truncated: false });
    expect(lens.maxMs).toBe(2);
  });

  it('is empty for a run without queries', () => {
    const lens = analyse([{ type: 'output', stream: 'stdout', text: 'plain PHP\n' }], { slowMs });
    expect(lens).toEqual({
      queries: [],
      groups: [],
      maxMs: 0,
      counts: { queries: 0, duplicates: 0, slow: 0, totalMs: 0, truncated: false },
    });
  });

  it('knows when the 1,000-query cap was hit, and analyses the captured queries only', () => {
    const capped = analyse([query(USERS), { type: 'status', code: 'truncated', detail: 'queries' }], {
      slowMs,
    });
    expect(capped.counts).toMatchObject({ queries: 1, truncated: true });
    const output = analyse([query(USERS), { type: 'status', code: 'truncated', detail: 'output' }], {
      slowMs,
    });
    expect(output.counts.truncated).toBe(false);
  });

  it('still analyses events without the lens facts (an older loader, the mock showcase)', () => {
    const bare = (sql: string, bindings: QueryEvent['bindings']): QueryEvent => ({
      type: 'query',
      sql,
      bindings,
      timeMs: 1,
      connection: 'mysql',
    });
    const lens = analyse(
      [
        bare(USERS, []),
        bare(POSTS, [1]),
        bare(POSTS, [2]),
        bare(POSTS, [3]),
        bare('update `users` set `a` = ?', [1]),
      ],
      { slowMs },
    );
    expect(lens.groups).toEqual([
      { id: 0, table: 'posts', members: [1, 2, 3], totalMs: 3, origin: null, scratchpadLine: null },
    ]);
    expect(lens.counts).toMatchObject({ queries: 5, duplicates: 2 });
    expect(lens.queries[4]?.write).toEqual({ operation: 'update', rows: null });
  });
});

describe('memoising', () => {
  it('returns the same lens for the same events and threshold', () => {
    const events: CodeRunEvent[] = [query(USERS)];
    expect(analyse(events, { slowMs })).toBe(analyse(events, { slowMs }));
  });

  it('re-badges when the threshold changes', () => {
    const events: CodeRunEvent[] = [query(USERS, [], { timeMs: 60 })];
    const first = analyse(events, { slowMs });
    const lower = analyse(events, { slowMs: 50 });
    expect(lower).not.toBe(first);
    expect(lower.queries[0]?.slow).toBe(true);
    expect(first.queries[0]?.slow).toBe(false);
  });

  it('re-runs when the streaming run grew', () => {
    const events: CodeRunEvent[] = [query(POSTS, [1])];
    const first = analyse(events, { slowMs });
    events.push(query(POSTS, [2]));
    const grown = analyse(events, { slowMs });
    expect(grown).not.toBe(first);
    expect(grown.counts.queries).toBe(2);
    expect(grown.queries[1]?.duplicateOf).toBe(0);
    expect(analyse(events, { slowMs })).toBe(grown);
  });
});
