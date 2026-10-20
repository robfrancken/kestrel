import type { CodeRunEvent } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { analyse, type QueryEvent } from '#app/applets/code/features/workbench/lens';
import { diffQueries } from '../queries';

// Query-lens design §6.2 "Queries" and the plan's Review Focus 4: count and time per shape before → after, the N+1
// groups that appeared or went away, and both runs' lenses for their summary lines.

/** A query on the `mysql` connection from scratchpad line `line`, as C6's loader reports it. */
function query(sql: string, bindings: QueryEvent['bindings'], timeMs: number, line = 1): QueryEvent {
  return {
    type: 'query',
    sql,
    bindings,
    timeMs,
    connection: 'mysql',
    driver: 'mysql',
    database: 'shop',
    origin: { file: 'code://users', line },
    scratchpadLine: line,
    rows: null,
  };
}

const USERS = 'select * from `users`';
/** A lazy `$user->posts` load, once per user: C7's canned N+1. */
const LAZY = 'select * from `posts` where `posts`.`user_id` = ? and `posts`.`user_id` is not null';
/** The same posts, eager loaded with `with('posts')`. */
const EAGER = 'select * from `posts` where `posts`.`user_id` in (?, ?, ?)';

const slowMs = 100;

/** `User::all()` and each user's posts, lazily. */
const nPlusOne = (line = 2): CodeRunEvent[] => [
  query(USERS, [], 2, 1),
  ...[1, 2, 3].map((id) => query(LAZY, [id], 1, line)),
];
/** The fixed run: `User::with('posts')->get()`. */
const fixed = (): CodeRunEvent[] => [query(USERS, [], 2, 1), query(EAGER, [1, 2, 3], 1.5, 1)];

describe('diffQueries', () => {
  it('counts and times each shape on both sides, in order of first appearance', () => {
    const { shapes, lenses } = diffQueries(nPlusOne(), fixed(), slowMs);
    const [users, lazy] = lenses[0].queries;
    const eager = lenses[1].queries[1];
    expect(shapes).toEqual([
      { key: users?.key, sql: USERS, before: { count: 1, totalMs: 2 }, after: { count: 1, totalMs: 2 } },
      { key: lazy?.key, sql: LAZY, before: { count: 3, totalMs: 3 }, after: { count: 0, totalMs: 0 } },
      { key: eager?.key, sql: EAGER, before: { count: 0, totalMs: 0 }, after: { count: 1, totalMs: 1.5 } },
    ]);
  });

  it('lists the N+1 group the fix removed as gone', () => {
    const before = nPlusOne();
    const { groupsAppeared, groupsGone, lenses } = diffQueries(before, fixed(), slowMs);
    expect(groupsAppeared).toEqual([]);
    expect(groupsGone).toEqual([{ key: lenses[0].queries[1]?.key, table: 'posts', sql: LAZY }]);
  });

  it('lists an N+1 group that a change brought in as appeared', () => {
    const { groupsAppeared, groupsGone } = diffQueries(fixed(), nPlusOne(), slowMs);
    expect(groupsAppeared).toMatchObject([{ table: 'posts', sql: LAZY }]);
    expect(groupsGone).toEqual([]);
  });

  it('keeps a group that both runs have out of both lists, and tells a group from another line apart', () => {
    expect(diffQueries(nPlusOne(), nPlusOne(), slowMs)).toMatchObject({ groupsAppeared: [], groupsGone: [] });
    const moved = diffQueries(nPlusOne(2), nPlusOne(3), slowMs);
    expect(moved.groupsAppeared).toMatchObject([{ table: 'posts' }]);
    expect(moved.groupsGone).toMatchObject([{ table: 'posts' }]);
  });

  it("gives each run's lens, as the lens itself analyses it", () => {
    const before = nPlusOne();
    const after = fixed();
    const { lenses } = diffQueries(before, after, slowMs);
    expect(lenses[0]).toBe(analyse(before, { slowMs }));
    expect(lenses[1]).toBe(analyse(after, { slowMs }));
    expect(lenses.map((lens) => lens.counts.queries)).toEqual([4, 2]);
  });

  it('compares a run without queries', () => {
    const { shapes, groupsGone } = diffQueries(
      [{ type: 'output', stream: 'stdout', text: 'hi' }],
      nPlusOne(),
      slowMs,
    );
    expect(shapes.map((shape) => shape.before.count)).toEqual([0, 0]);
    expect(groupsGone).toEqual([]);
  });
});
