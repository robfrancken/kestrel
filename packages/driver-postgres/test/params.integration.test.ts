import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { PostgresSession } from '../src/session';
import { run, scratchDatabase, SERVERS, type Server } from './support';

// Bound parameters (WP 5.13, PARAM-2) against the Docker servers: the values travel in Bind, never in the SQL text.
// The conformance group bindParameters covers every type sample.

describe.each(SERVERS)('bound parameters on $label', (server: Server) => {
  let db: Awaited<ReturnType<typeof scratchDatabase>>;
  let session: PostgresSession;

  beforeAll(async () => {
    db = await scratchDatabase(server, 'pg-params');
    session = await db.connect();
    for (const sql of [
      'CREATE TABLE items (id integer PRIMARY KEY, name text NOT NULL)',
      `INSERT INTO items SELECT g, 'item ' || g FROM generate_series(1, 20) g`,
    ])
      await run(session, sql);
  });
  afterAll(async () => {
    await session.close();
    await db.drop();
  });

  it('binds a value into a WHERE', async () => {
    const out = await run(session, 'SELECT id, name FROM items WHERE id = $1 OR id = $2 ORDER BY id', {
      params: [3, { $t: 'bigint', v: '7' }],
    });
    expect(out.rows).toEqual([
      [3, 'item 3'],
      [7, 'item 7'],
    ]);
  });

  it('EXPLAIN takes a bound value', async () => {
    const out = await run(session, 'EXPLAIN SELECT name FROM items WHERE id = $1', { params: [5] });
    expect(out.rows.length).toBeGreaterThan(0);
    expect(out.rows.flat().join('\n')).toMatch(/items/);
  });

  it('a quote, a semicolon and -- stay one value', async () => {
    const value = "x'); DROP TABLE items; --";
    await run(session, 'INSERT INTO items (id, name) VALUES ($1, $2)', { params: [100, value] });
    const out = await run(session, 'SELECT name FROM items WHERE id = $1', { params: [100] });
    expect(out.rows).toEqual([[value]]);
    const count = await run(session, 'SELECT count(*) FROM items');
    expect(count.rows).toEqual([[21]]);
  });

  it('a repeated placeholder reads one value', async () => {
    const out = await run(session, 'SELECT $1::int + $1::int AS twice', { params: [21] });
    expect(out.rows).toEqual([[42]]);
  });
});
