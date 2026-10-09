import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';

import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { connectSqlite, type SqliteSession } from '../src/session';
import { params, seedFile, signal, tempDir, tempFile } from './support';

// Opening a database (WP 1.3 item 2, acceptance criteria 5 and 6).

const sessions: SqliteSession[] = [];
afterEach(async () => {
  for (const session of sessions.splice(0)) await session.close();
});

async function open(overrides: Parameters<typeof params>[0] = {}): Promise<SqliteSession> {
  const session = await connectSqlite(params(overrides), signal());
  sessions.push(session);
  return session;
}

const journalMode = (file: string): string => {
  const db = new Database(file, { readonly: true });
  const mode = db.pragma('journal_mode', { simple: true });
  db.close();
  return String(mode);
};

describe('connectSqlite', () => {
  it('fails with NOT_FOUND for a missing file without options.create, and creates nothing', async () => {
    const file = tempFile('missing.db');
    await expect(open({ file })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(existsSync(file)).toBe(false);
  });

  it('creates the file with options.create', async () => {
    const file = tempFile('created.sqlite');
    const session = await open({ file, options: { create: 'true' } });
    expect(session.isAlive()).toBe(true);
    expect(existsSync(file)).toBe(true);
  });

  it('fails with IO_ERROR when the path is a folder', async () => {
    await expect(open({ file: tempDir() })).rejects.toMatchObject({ code: 'IO_ERROR' });
  });

  it('fails with NOT_FOUND when the folder does not exist, even with options.create', async () => {
    const file = join(tempDir(), 'no-such-folder', 'x.db');
    await expect(open({ file, options: { create: 'true' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('rejects a session without a file with INVALID_INPUT', async () => {
    await expect(open({ file: null })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(open({ file: '  ' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('opens :memory:', async () => {
    const session = await open({ file: ':memory:' });
    expect(await session.run('SELECT 1 AS one')).toEqual([{ one: 1 }]);
  });

  it('expands ~ to the home folder', async () => {
    const file = seedFile();
    const fromHome = relative(homedir(), file);
    // Only meaningful when the temp folder is under the home folder; otherwise ~ cannot name it.
    if (fromHome.startsWith('..')) return;
    const session = await open({ file: `~/${fromHome}` });
    expect(await session.run("SELECT name FROM sqlite_schema WHERE name = 't'")).toEqual([{ name: 't' }]);
  });

  it('reports server info, backend id, database and schema', async () => {
    const session = await open();
    expect(session.server.version).toMatch(/^3\.\d+\.\d+$/);
    const [major = 0, minor = 0, patch = 0] = session.server.version.split('.').map(Number);
    expect(session.server.versionNumber).toBe(major * 1_000_000 + minor * 1000 + patch);
    expect(session.server.flavor).toBeNull();
    expect(session.backendId).toMatch(/^\d+$/);
    expect(await session.currentDatabase()).toBe('main');
    expect(await session.currentSchema()).toBeNull();
  });

  it('opens read-only sessions readonly with query_only, rejecting writes with READ_ONLY_VIOLATION', async () => {
    const file = seedFile();
    const session = await open({ file, readOnly: true });
    expect(await session.run('PRAGMA query_only')).toEqual([{ query_only: 1 }]);
    await expect(session.run("INSERT INTO t (name) VALUES ('x')")).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    // query_only is what stops turning it off again from mattering: the file handle itself is read-only.
    await session.run('PRAGMA query_only = OFF').catch(() => undefined);
    await expect(session.run("INSERT INTO t (name) VALUES ('x')")).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(await session.run('SELECT count(*) AS n FROM t')).toEqual([{ n: 0 }]);
  });

  it('never creates a file for a read-only session', async () => {
    const file = tempFile('ro-missing.db');
    await expect(open({ file, readOnly: true, options: { create: 'true' } })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(existsSync(file)).toBe(false);
  });

  it('applies query_only to a read-only :memory: session', async () => {
    const session = await open({ readOnly: true });
    await expect(session.run('CREATE TABLE x (a)')).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
  });

  it('takes the busy timeout and foreign keys from the options, with defaults', async () => {
    const defaults = await open();
    expect(await defaults.run('PRAGMA busy_timeout')).toEqual([{ timeout: 5000 }]);
    expect(await defaults.run('PRAGMA foreign_keys')).toEqual([{ foreign_keys: 1 }]);
    const custom = await open({ options: { busyTimeoutMs: '250', foreignKeys: 'false' } });
    expect(await custom.run('PRAGMA busy_timeout')).toEqual([{ timeout: 250 }]);
    expect(await custom.run('PRAGMA foreign_keys')).toEqual([{ foreign_keys: 0 }]);
  });

  it('rejects a busy timeout that is not a number with INVALID_INPUT', async () => {
    await expect(open({ options: { busyTimeoutMs: 'soon' } })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  // Only WAL is stored in the file; the other modes are per connection, so a fresh reader always sees 'delete'.
  it.each(['wal', 'delete'])('leaves the journal mode %s unchanged', async (mode) => {
    const file = seedFile(`PRAGMA journal_mode = ${mode}; CREATE TABLE t (id INTEGER PRIMARY KEY)`);
    expect(journalMode(file)).toBe(mode);
    const session = await open({ file });
    await session.run('SELECT * FROM t');
    await session.close();
    const reader = await open({ file, readOnly: true });
    await reader.close();
    expect(journalMode(file)).toBe(mode);
  });

  it('terminates the worker on close and stays closed', async () => {
    const session = await open();
    const worker = session.worker;
    expect(worker?.running).toBe(true);
    await session.close();
    expect(session.isAlive()).toBe(false);
    expect(worker?.running).toBe(false);
    await expect(session.run('SELECT 1')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    await session.close();
  });

  it('honours an aborted signal', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(connectSqlite(params(), controller.signal)).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});
