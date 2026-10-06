import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { openStore } from '../../src/store';
import { openDatabase } from '../../src/store/sqlite/database';
import { schemaVersion, MIGRATIONS } from '../../src/store/sqlite/migrate';
import { createSqliteStore } from '../../src/store/sqlite';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-store-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const posix = process.platform !== 'win32';

describe('openDatabase', () => {
  it('turns on WAL and foreign keys, and migrates', () => {
    const db = openDatabase(path.join(dir, 'suite.db'));
    try {
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(schemaVersion(db)).toBe(MIGRATIONS.at(-1)?.version);
    } finally {
      db.close();
    }
  });

  it.skipIf(!posix)('creates the database file and its WAL with mode 0600', () => {
    const file = path.join(dir, 'nested', 'suite.db');
    const db = openDatabase(file);
    try {
      db.prepare("INSERT INTO ui_state (key, value) VALUES ('k', '1')").run();
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(`${file}-wal`).mode & 0o777).toBe(0o600);
    } finally {
      db.close();
    }
  });

  it.skipIf(!posix)('tightens the mode of an existing file', async () => {
    const file = path.join(dir, 'suite.db');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, '', { mode: 0o644 });
    openDatabase(file).close();
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe('createSqliteStore and openStore', () => {
  it('persists across reopening the same file', () => {
    const file = path.join(dir, 'suite.db');
    const first = createSqliteStore(file);
    first.uiState.set('k', { a: 1 });
    first.close();
    const second = createSqliteStore(file);
    expect(second.uiState.get('k')).toEqual({ a: 1 });
    second.close();
  });

  it('opens <dataDir>/suite.db', () => {
    const store = openStore({
      dataDir: dir,
      tempDir: path.join(dir, 'tmp'),
      logsDir: path.join(dir, 'logs'),
    });
    store.uiState.set('k', 1);
    store.close();
    expect(statSync(path.join(dir, 'suite.db')).isFile()).toBe(true);
  });

  it('rejects calls after close', () => {
    const store = createSqliteStore(path.join(dir, 'suite.db'));
    store.close();
    expect(() => store.uiState.get('k')).toThrow(/closed/);
  });
});
