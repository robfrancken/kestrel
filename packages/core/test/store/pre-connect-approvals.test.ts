import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import { STORES, useStore } from './fixtures';

// Database 1.x amendment 2: the pre-connect commands the user approved in main's native dialog, by invocation hash
// only, in both stores. Only the core writes them (runtime/pre-connect/confirm.ts); no RPC method does.

const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

describe.each(STORES)('%s store: pre-connect approvals', (_name, make) => {
  const f = useStore(make);

  it('approves nothing until a hash is added', () => {
    expect(f.store.preConnectApprovals.has(HASH)).toBe(false);
  });

  it('approves exactly the hashes added', () => {
    f.store.preConnectApprovals.add(HASH);
    expect(f.store.preConnectApprovals.has(HASH)).toBe(true);
    expect(f.store.preConnectApprovals.has(OTHER)).toBe(false);
    expect(f.store.preConnectApprovals.has(HASH.toUpperCase())).toBe(false);
  });

  it('adds an approved hash again without failing', () => {
    f.store.preConnectApprovals.add(HASH);
    expect(() => f.store.preConnectApprovals.add(HASH)).not.toThrow();
    expect(f.store.preConnectApprovals.has(HASH)).toBe(true);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.preConnectApprovals.has(HASH)).toThrow(/closed/);
    expect(() => f.store.preConnectApprovals.add(HASH)).toThrow(/closed/);
  });
});

describe('sqlite store: pre-connect approvals on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('keeps approvals across reopening', () => {
    f.store.preConnectApprovals.add(HASH);
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.preConnectApprovals.has(HASH)).toBe(true);
  });

  it('stores the hash and when it was first approved, nothing else', () => {
    f.store.preConnectApprovals.add(HASH);
    f.clock.now = '2026-10-03T10:00:00.000Z';
    f.store.preConnectApprovals.add(HASH);
    f.store.close();
    const db = new Database(path.join(f.dir, 'suite.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT * FROM pre_connect_approvals').all()).toEqual([
        { hash: HASH, approved_at: '2026-10-02T10:00:00.000Z' },
      ]);
    } finally {
      db.close();
    }
  });
});
