import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openStore } from '../../src/store';
import { createSqliteStore } from '../../src/store/sqlite';
import { historyEntry } from './fixtures';

// Spec 01 §4.6: history is pruned at startup and every 24 hours, with the history.* settings.
let dir: string;
const paths = () => ({ dataDir: dir, tempDir: path.join(dir, 'tmp'), logsDir: path.join(dir, 'logs') });
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-prune-'));
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(new Date('2026-10-02T10:00:00.000Z'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

const sqls = (store: ReturnType<typeof openStore>): string[] =>
  store.history.search({ limit: 100 }).map((e) => e.sql);

describe('openStore history pruning', () => {
  it('prunes at startup with the stored settings', () => {
    const seed = createSqliteStore(path.join(dir, 'suite.db'));
    seed.settings.set('history.retentionDays', 10);
    seed.history.add(historyEntry('2026-09-01T00:00:00.000Z', { sql: 'SELECT old' }));
    seed.history.add(historyEntry('2026-10-01T00:00:00.000Z', { sql: 'SELECT new' }));
    seed.close();
    const store = openStore(paths());
    expect(sqls(store)).toEqual(['SELECT new']);
    store.close();
  });

  it('prunes again every 24 hours, reading the settings each time, and stops when closed', () => {
    const store = openStore(paths());
    store.history.add(historyEntry('2026-10-01T00:00:00.000Z', { sql: 'SELECT a' }));
    store.history.add(historyEntry('2026-10-02T00:00:00.000Z', { sql: 'SELECT b' }));
    store.settings.set('history.maxEntries', 1);
    vi.advanceTimersByTime(23 * 3_600_000);
    expect(sqls(store)).toHaveLength(2);
    vi.advanceTimersByTime(3_600_000);
    expect(sqls(store)).toEqual(['SELECT b']);
    store.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the core running when a scheduled prune fails, and retries the next day', () => {
    const store = openStore(paths());
    const prune = vi.spyOn(store.history, 'prune').mockImplementationOnce(() => {
      throw new Error('disk full');
    });
    expect(() => vi.advanceTimersByTime(24 * 3_600_000)).not.toThrow();
    vi.advanceTimersByTime(24 * 3_600_000);
    expect(prune).toHaveBeenCalledTimes(2);
    store.close();
  });
});
