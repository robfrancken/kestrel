import pg from 'pg';
import { describe, expect, it } from 'vitest';

import { openTunnel } from '../src';
import { bastionA, bastionB, credentials } from './helpers/env';
import { PG_PRIVATE, tunnelOptions } from './helpers/tunnel';

// Acceptance criterion 6, a benchmark: 100,000 rows from pg-private through two hops against the same query on
// pg18 directly (both Postgres 18). Opt in with SUITE_BENCH=1; the numbers go in the PR.

const ROWS = 100_000;
const SQL = `select g as id, md5(g::text) as hash, now() as at from generate_series(1, ${ROWS}) g`;

async function timeQuery(port: number): Promise<{ ms: number; rows: number }> {
  const client = new pg.Client({
    host: '127.0.0.1',
    port,
    user: 'postgres',
    password: credentials.pgPassword,
    database: 'postgres',
  });
  await client.connect();
  try {
    await client.query('select 1'); // warm up the session
    const started = performance.now();
    const result = await client.query({ text: SQL, rowMode: 'array' });
    return { ms: performance.now() - started, rows: result.rowCount ?? 0 };
  } finally {
    await client.end();
  }
}

const best = async (runs: number, port: number) => {
  const times: number[] = [];
  for (let i = 0; i < runs; i += 1) {
    const { ms, rows } = await timeQuery(port);
    expect(rows).toBe(ROWS);
    times.push(ms);
  }
  return Math.min(...times);
};

describe.skipIf(!process.env['SUITE_BENCH'])('throughput through two hops', () => {
  it('streams 100,000 rows within 3× of a direct connection', async () => {
    const tunnel = await openTunnel(tunnelOptions([bastionA(), bastionB()], PG_PRIVATE));
    try {
      const direct = await best(3, 54318);
      const tunnelled = await best(3, tunnel.localPort);
      const ratio = tunnelled / direct;
      console.log(
        `[bench] ${ROWS} rows: direct pg18 ${direct.toFixed(0)} ms, pg-private via 2 hops ${tunnelled.toFixed(0)} ms, ratio ${ratio.toFixed(2)}×`,
      );
      expect(ratio).toBeLessThan(3);
    } finally {
      await tunnel.close();
    }
  });
});
