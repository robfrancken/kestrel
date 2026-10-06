import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '../../src/store/sqlite';
import { historyEntry, useStore } from './fixtures';

// SQLite-only history behaviour: the time-ordered row key behind newest-first paging.
describe('sqlite store: history ordering', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('orders entries with the same executedAt newest-added first, beyond 1024 in one millisecond', () => {
    const at = '2026-10-02T10:00:00.000Z';
    for (let i = 0; i < 1100; i++) f.store.history.add(historyEntry(at, { sql: `SELECT ${i}` }));
    f.store.history.add(historyEntry('2026-10-02T10:00:00.001Z', { sql: 'SELECT later' }));
    f.store.history.add(historyEntry('2026-10-02T09:59:59.999Z', { sql: 'SELECT earlier' }));
    const sqls = f.store.history.search({ limit: 500 }).map((e) => e.sql);
    expect(sqls.slice(0, 3)).toEqual(['SELECT later', 'SELECT 1099', 'SELECT 1098']);
    const page = f.store.history.search({ text: 'SELECT', before: at, limit: 5 }).map((e) => e.sql);
    expect(page).toEqual(['SELECT earlier']);
  });

  it('orders by instant, whatever the timestamp offset', () => {
    f.store.history.add(historyEntry('2026-10-02T12:00:00.000+02:00', { sql: 'SELECT ten utc' }));
    f.store.history.add(historyEntry('2026-10-02T11:00:00.000Z', { sql: 'SELECT eleven utc' }));
    expect(f.store.history.search({ limit: 5 }).map((e) => e.sql)).toEqual([
      'SELECT eleven utc',
      'SELECT ten utc',
    ]);
  });

  it('rejects an entry whose executedAt is not a timestamp', () => {
    expect(() => f.store.history.add(historyEntry('yesterday'))).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT' }),
    );
  });
});
