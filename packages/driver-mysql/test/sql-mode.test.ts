import { EventEmitter } from 'node:events';

import type { ExecuteOptions } from '@suite/driver-api';
import { describe, expect, it, vi } from 'vitest';

import { executeStatement, maySetSqlMode, SERVER_REREAD_TIMEOUT_MS } from '../src/execute';
import type { MysqlSession } from '../src/session';

// Which statements make the session read its server facts again (ROB-96): the dialect escapes literals for the
// session's NO_BACKSLASH_ESCAPES, so it must follow a statement that changes sql_mode, startup SQL included.
describe('maySetSqlMode', () => {
  it.each([
    "SET SESSION sql_mode = 'STRICT_ALL_TABLES'",
    "set sql_mode = ''",
    "SET @@SESSION.SQL_MODE = CONCAT(@@SESSION.sql_mode, ',NO_BACKSLASH_ESCAPES')",
    "SET @@sql_mode := 'ANSI'",
    "SET `sql_mode` = 'ANSI'",
    "SET time_zone = '+00:00', sql_mode = ''",
    "PREPARE s FROM 'SET sql_mode = ''''' ",
    'EXECUTE s',
    "EXECUTE IMMEDIATE CONCAT('SET sql', '_mode = ''''')",
    'BEGIN NOT ATOMIC EXECUTE IMMEDIATE @s; END',
  ])('re-reads after %s', (sql) => {
    expect(maySetSqlMode(sql)).toBe(true);
  });

  it.each([
    'SELECT 1',
    "SET time_zone = '+00:00'",
    'SET SESSION TRANSACTION READ ONLY',
    'INSERT INTO sql_modes (a) VALUES (1)',
    'SELECT executed FROM jobs',
  ])('does not re-read after %s', (sql) => {
    expect(maySetSqlMode(sql)).toBe(false);
  });
});

/** A session whose mysql2 query is an emitter the test drives; reading the server facts again clears sql_mode. */
function fakeSession() {
  const query = new EventEmitter();
  let cancelRequested = false;
  const fake = {
    connection: { query: () => query, pause: () => undefined, resume: () => undefined },
    server: { version: '8.4.0', versionNumber: 80400, flavor: 'mysql', sqlMode: 'NO_BACKSLASH_ESCAPES' },
    beginStatement: () => undefined,
    endStatement: () => cancelRequested,
    requestCancel: () => (cancelRequested = true),
    statementFailed: () => undefined,
    noteStatus: () => undefined,
    lastEofWarnings: () => 0,
    query: () => Promise.resolve([]),
    readServer: vi.fn(() => {
      fake.server = { ...fake.server, sqlMode: '' };
      return Promise.resolve();
    }),
  };
  return { fake, session: fake as unknown as MysqlSession, query };
}

const options = (signal = new AbortController().signal): ExecuteOptions => ({
  signal,
  batchSize: 10,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

/** The sql_mode the session holds when the statement's promise settles, and how it settled. */
const settled = (fake: ReturnType<typeof fakeSession>['fake'], promise: Promise<unknown>) =>
  promise.then(
    () => ({ outcome: 'ok', sqlMode: fake.server.sqlMode }),
    (error: { code?: string }) => ({ outcome: error.code, sqlMode: fake.server.sqlMode }),
  );

// ROB-100: a SET sql_mode that completes as the user cancels, or a statement that fails after changing it, still
// leaves the session in its new mode, so the facts are read again before the statement settles, however it ends.
describe('reading sql_mode again', () => {
  const SET = "SET SESSION sql_mode = ''";

  it('after a statement that succeeds', async () => {
    const { fake, session, query } = fakeSession();
    const done = settled(fake, executeStatement(session, SET, options()));
    query.emit('result', { affectedRows: 0, insertId: 0, serverStatus: 0, warningStatus: 0 });
    query.emit('end');
    expect(await done).toEqual({ outcome: 'ok', sqlMode: '' });
    expect(fake.readServer).toHaveBeenCalledOnce();
  });

  it('after a statement that fails', async () => {
    const { fake, session, query } = fakeSession();
    const done = settled(fake, executeStatement(session, SET, options()));
    query.emit(
      'error',
      Object.assign(new Error('Variable cannot be set'), { errno: 1231, sqlState: '42000' }),
    );
    expect(await done).toEqual({ outcome: 'QUERY_ERROR', sqlMode: '' });
    expect(fake.readServer).toHaveBeenCalledOnce();
  });

  it('after a statement cancelled as it completes', async () => {
    const { fake, session, query } = fakeSession();
    const abort = new AbortController();
    const done = settled(fake, executeStatement(session, SET, options(abort.signal)));
    abort.abort();
    query.emit('result', { affectedRows: 0, insertId: 0, serverStatus: 0, warningStatus: 0 });
    query.emit('end');
    expect(await done).toEqual({ outcome: 'CANCELLED', sqlMode: '' });
    expect(fake.readServer).toHaveBeenCalledOnce();
  });

  it('gives up on a re-read that hangs after a cancel, reading sql_mode as the escaping mode', async () => {
    vi.useFakeTimers();
    try {
      const { fake, session, query } = fakeSession();
      fake.readServer.mockImplementation(() => new Promise<void>(() => undefined));
      const abort = new AbortController();
      const done = settled(fake, executeStatement(session, SET, options(abort.signal)));
      abort.abort();
      query.emit('result', { affectedRows: 0, insertId: 0, serverStatus: 0, warningStatus: 0 });
      query.emit('end');
      await vi.advanceTimersByTimeAsync(SERVER_REREAD_TIMEOUT_MS);
      expect(await done).toEqual({ outcome: 'CANCELLED', sqlMode: '' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never for a statement that cannot change it', async () => {
    const { fake, session, query } = fakeSession();
    const done = settled(fake, executeStatement(session, 'SELECT 1', options()));
    query.emit('error', new Error('boom'));
    expect(await done).toMatchObject({ sqlMode: 'NO_BACKSLASH_ESCAPES' });
    expect(fake.readServer).not.toHaveBeenCalled();
  });
});
