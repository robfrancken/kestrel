import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import type { HistoryEntry } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createSqliteStore } from '../../src/store/sqlite';
import type { AppStore } from '../../src/store/types';
import { connection, historyEntry } from './fixtures';

// Spec 01 §4.6: every store call p95 < 5 ms, full-text history search < 50 ms, at 100,000 history entries.
// Slow to set up, so it runs only with SUITE_BENCH=1: `SUITE_BENCH=1 pnpm vitest run packages/core/test/store/performance.test.ts`.

const ENTRIES = 100_000;
const RUNS = 200;
const tables = ['users', 'orders', 'invoices', 'products', 'sessions', 'audit_log', 'payments', 'customers'];

function p95(run: (i: number) => unknown): number {
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const start = performance.now();
    run(i);
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(RUNS * 0.95)] ?? Infinity;
}

describe.runIf(process.env['SUITE_BENCH'])('app store performance at 100,000 history entries', () => {
  let dir: string;
  let store: AppStore;
  const results: Record<string, number> = {};

  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'suite-bench-'));
    store = createSqliteStore(path.join(dir, 'suite.db'));
    const start = Date.parse('2026-01-01T00:00:00.000Z');
    for (let i = 0; i < ENTRIES; i++) {
      const table = tables[i % tables.length] ?? 'users';
      const status: HistoryEntry['status'] = i % 17 === 0 ? 'error' : 'ok';
      store.history.add(
        historyEntry(new Date(start + i * 60_000).toISOString(), {
          connectionId: `c${i % 10}`,
          status,
          sql: `SELECT id, name, created_at FROM ${table} WHERE id = ${i} AND tenant_id = ${i % 97} ORDER BY created_at DESC`,
        }),
      );
    }
    for (let i = 0; i < 200; i++) store.connections.save(connection(`c${i}`, { order: i }));
  }, 300_000);

  afterAll(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
    console.table(Object.entries(results).map(([call, ms]) => ({ call, 'p95 ms': ms.toFixed(3) })));
  });

  const budget = (name: string, ms: number, run: (i: number) => unknown): void => {
    it(`${name}: p95 < ${ms} ms`, () => {
      const value = p95(run);
      results[name] = value;
      expect(value).toBeLessThan(ms);
    }, 60_000);
  };

  budget('history.add', 5, (i) => store.history.add(historyEntry(new Date(Date.now() + i).toISOString())));
  budget('history.search (latest page)', 5, () => store.history.search({ limit: 100 }));
  budget('history.search (connection)', 5, (i) =>
    store.history.search({ connectionId: `c${i % 10}`, limit: 100 }),
  );
  budget('history.search (status + cursor)', 5, (i) =>
    store.history.search({
      status: 'error',
      before: `2026-02-${String((i % 27) + 1).padStart(2, '0')}`,
      limit: 100,
    }),
  );
  budget('history.search FTS (common text)', 50, () =>
    store.history.search({ text: 'FROM users', limit: 100 }),
  );
  budget('history.search FTS (rare text)', 50, (i) =>
    store.history.search({ text: `id = ${(i * 499) % ENTRIES} AND`, limit: 100 }),
  );
  budget('history.search FTS (no match)', 50, () =>
    store.history.search({ text: 'no such text', limit: 100 }),
  );
  budget('history.search FTS + connection', 50, (i) =>
    store.history.search({ text: 'invoices', connectionId: `c${i % 10}`, limit: 100 }),
  );
  budget('history.search scan (2 chars)', 50, () => store.history.search({ text: '%%', limit: 100 }));
  budget('history.prune (nothing to remove)', 5, () =>
    store.history.prune({ maxEntries: 1_000_000, retentionDays: 0 }),
  );
  budget('connections.list (200)', 5, () => store.connections.list());
  budget('connections.get', 5, (i) => store.connections.get(`c${i % 200}`));
  budget('connections.save', 5, (i) => store.connections.save(connection(`c${i % 200}`, { order: i % 200 })));
  budget('secrets.set', 5, (i) =>
    store.secrets.set(`c${i % 200}`, 'dbPassword', { ciphertext: 'x', backend: 'b' }),
  );
  budget('settings.get', 5, () => store.settings.get());
  budget('settings.set', 5, (i) => store.settings.set('editor.fontSize', 10 + (i % 10)));
  budget('workspace.save', 5, (i) =>
    store.workspace.save({
      windowId: `w${i % 4}`,
      activeApplet: 'database',
      database: {
        activeConnectionId: null,
        connections: [],
        layout: {
          sidebarWidth: 260,
          rightPanel: { open: false, width: 320, view: null },
          bottomPanel: { open: false, height: 200, view: null },
        },
      },
      applets: {},
      activeProject: null,
    }),
  );
  budget('drafts.save', 5, (i) =>
    store.drafts.save({
      tabId: `t${i % 20}`,
      content: 'SELECT 1'.repeat(500),
      cursor: 0,
      selection: null,
      updatedAt: '2026-10-02T10:00:00.000Z',
    }),
  );
  budget('uiState.set', 5, (i) => store.uiState.set(`k${i % 50}`, { widths: [100, 200, 300] }));
});
