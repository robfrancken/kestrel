import { describe, expect, it } from 'vitest';

import { cancelDuckdb } from '../src/cancel';
import { connectDuckdb } from '../src/session';
import { params, run } from './support';

// WP 5.4 plan §2.7: cancel and the statement timeout interrupt DuckDB; the session carries on.

const SLOW = 'SELECT count(*) FROM range(30000000000) t(i) WHERE hash(i) % 7 = 0';
const signal = new AbortController().signal;

describe('cancel', () => {
  it('stops a long statement within a second, through the signal', async () => {
    const session = await connectDuckdb(params(), signal);
    try {
      const controller = new AbortController();
      const started = Date.now();
      const running = run(session, SLOW, { signal: controller.signal });
      setTimeout(() => controller.abort(), 200);
      await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
      expect(Date.now() - started).toBeLessThan(1200);
      expect((await run(session, 'SELECT 42')).rows).toEqual([[42]]);
    } finally {
      await session.close();
    }
  });

  it('stops it through the descriptor, inside a transaction, which ROLLBACK then ends', async () => {
    const session = await connectDuckdb(params(), signal);
    try {
      await run(session, 'BEGIN');
      const running = run(session, SLOW);
      setTimeout(() => void cancelDuckdb(session), 200);
      await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
      expect(['active', 'failed']).toContain(session.transactionState());
      await run(session, 'ROLLBACK');
      expect(session.transactionState()).toBe('idle');
      expect((await run(session, 'SELECT 42')).rows).toEqual([[42]]);
    } finally {
      await session.close();
    }
  });

  it('times a statement out after statementTimeoutMs', async () => {
    const session = await connectDuckdb(params({ statementTimeoutMs: 200 }), signal);
    try {
      await expect(run(session, SLOW)).rejects.toMatchObject({ code: 'TIMEOUT' });
      expect((await run(session, 'SELECT 42')).rows).toEqual([[42]]);
    } finally {
      await session.close();
    }
  });

  it('refuses a session that is not DuckDB', async () => {
    await expect(cancelDuckdb({} as never)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
