import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import { MIGRATIONS, migrate } from '#core/store/sqlite/migrate';
import { STORES, useStore } from './fixtures';

// Database 1.x amendment 2: the pre-connect commands (and, since ROB-121, other programs) the user approved in main's native dialog, by invocation hash
// only, in both stores. Only the core writes them (runtime/pre-connect/confirm.ts); no RPC method does.

const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

describe.each(STORES)('%s store: program approvals', (_name, make) => {
  const f = useStore(make);

  it('approves nothing until a hash is added', () => {
    expect(f.store.programApprovals.has(HASH)).toBe(false);
  });

  it('approves exactly the hashes added', () => {
    f.store.programApprovals.add(HASH);
    expect(f.store.programApprovals.has(HASH)).toBe(true);
    expect(f.store.programApprovals.has(OTHER)).toBe(false);
    expect(f.store.programApprovals.has(HASH.toUpperCase())).toBe(false);
  });

  it('adds an approved hash again without failing', () => {
    f.store.programApprovals.add(HASH);
    expect(() => f.store.programApprovals.add(HASH)).not.toThrow();
    expect(f.store.programApprovals.has(HASH)).toBe(true);
  });

  it('fails once the store is closed', () => {
    f.store.close();
    expect(() => f.store.programApprovals.has(HASH)).toThrow(/closed/);
    expect(() => f.store.programApprovals.add(HASH)).toThrow(/closed/);
  });
});

describe('sqlite store: program approvals on disk', () => {
  const f = useStore((options, dir) => createSqliteStore(path.join(dir, 'suite.db'), options));

  it('keeps approvals across reopening', () => {
    f.store.programApprovals.add(HASH);
    f.store.close();
    f.store = createSqliteStore(path.join(f.dir, 'suite.db'));
    expect(f.store.programApprovals.has(HASH)).toBe(true);
  });

  it('stores the hash and when it was first approved, nothing else', () => {
    f.store.programApprovals.add(HASH);
    f.clock.now = '2026-10-03T10:00:00.000Z';
    f.store.programApprovals.add(HASH);
    f.store.close();
    const db = new Database(path.join(f.dir, 'suite.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT * FROM program_approvals').all()).toEqual([
        { hash: HASH, approved_at: '2026-10-02T10:00:00.000Z' },
      ]);
    } finally {
      db.close();
    }
  });
});

describe('sqlite store: program approvals after the rename', () => {
  it('keeps pre-connect hashes across the rename', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'suite-store-')), 'suite.db');
    const db = new Database(file);
    try {
      // A version 8 database, as an earlier build left it.
      migrate(db, MIGRATIONS.slice(0, 8));
      db.prepare('INSERT INTO pre_connect_approvals (hash, approved_at) VALUES (?, ?)').run(
        HASH,
        '2026-10-01T10:00:00.000Z',
      );
    } finally {
      db.close();
    }
    const store = createSqliteStore(file);
    try {
      expect(store.programApprovals.has(HASH)).toBe(true);
      expect(store.programApprovals.has(OTHER)).toBe(false);
    } finally {
      store.close();
      rmSync(path.dirname(file), { recursive: true, force: true });
    }
  });
});
