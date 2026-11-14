import { describe, expect, it } from 'vitest';

import { interceptOf, SessionState, unquote } from '../src/state';
import { fakeClickhouse, rowsReply } from './support/fake-clickhouse';
import { collect, connected } from './sessions';

// Plan §2.5 (Review Focus 4): the state the driver keeps, sent with every request, and the statements it handles
// itself: USE, SET, SET ROLE, SET readonly, temporary tables and transaction control.

const run = async (sql: string, fake = fakeClickhouse(), overrides = {}) => {
  const session = await connected(fake, overrides);
  return { session, fake, result: await session.execute(sql, collect()) };
};

describe('session state', () => {
  it('USE checks the database exists, then later requests carry it (Review Focus 4)', async () => {
    const { session, fake } = await run('USE other');
    expect(fake.calls[0]?.sql).toBe('EXISTS DATABASE `other`');
    await session.execute('SET max_threads = 2', collect());
    await session.execute('SELECT 1', collect());
    expect(fake.calls.at(-1)?.settings).toMatchObject({ database: 'other', max_threads: '2' });
    await expect(session.currentDatabase()).resolves.toBe('other');
  });

  it('USE of a database that doesn’t exist is DATABASE_NOT_FOUND, and the state stays', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext(rowsReply([['result', 'UInt8']], [[0]]));
    await expect(session.execute('USE `nope`', collect())).rejects.toMatchObject({
      code: 'DATABASE_NOT_FOUND',
    });
    expect(session.state.database).toBe('default');
    fake.replyNext(rowsReply([['result', 'UInt8']], [[1]]));
    await session.useDatabase('x`y');
    expect(fake.calls.at(-1)?.sql).toBe('EXISTS DATABASE `x``y`');
    expect(session.state.database).toBe('x`y');
  });

  it('SET is sent once, then each pair is stored, a string literal unquoted', async () => {
    const { session, fake, result } = await run("SET max_threads = 2, log_comment = 'a\\'b'");
    expect(fake.calls.map((c) => c.sql)).toEqual(["SET max_threads = 2, log_comment = 'a\\'b'"]);
    expect(result).toMatchObject({ command: 'SET', returnedRows: false });
    expect(session.state.settings).toEqual(
      new Map([
        ['max_threads', '2'],
        ['log_comment', "a'b"],
      ]),
    );
  });

  it('a SET the server refuses stores nothing', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    fake.replyNext({ error: { code: 115, message: 'Unknown setting nope', type: 'UNKNOWN_SETTING' } });
    await expect(session.execute('SET nope = 1', collect())).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    expect(session.state.settings.size).toBe(0);
  });

  it('SET readonly = 1 or 2 turns read-only on, sending and storing nothing', async () => {
    for (const level of ['1', '2', "'2'"]) {
      const { session, fake } = await run(`SET readonly = ${level}`);
      expect(fake.calls).toHaveLength(0);
      expect(session.state.readOnly).toBe(true);
      expect(session.state.settings.size).toBe(0);
    }
  });

  it('with a profile readonly = 2, SET readonly = 2 succeeds without a request (the core’s read-only statement)', async () => {
    const { session, fake } = await run('SET readonly = 2', fakeClickhouse({ readonly: 2 }));
    expect(fake.calls).toHaveLength(0);
    expect(session.state.readOnly).toBe(true);
  });

  it('SET readonly = 0 turns read-only off locally; a profile readonly = 2 refuses it', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    await session.execute('SET readonly = 1', collect());
    // A read-only session refuses it in layer 1 (§2.11); turned off another way, it's local.
    session.state.readOnly = false;
    await session.execute('SET readonly = 0', collect());
    expect(session.state.readOnly).toBe(false);
    expect(fake.calls).toHaveLength(0);
    const profile = await connected(fakeClickhouse({ readonly: 2 }));
    profile.state.readOnly = false;
    await expect(profile.execute('SET readonly = 0', collect())).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
      message: 'This ClickHouse user is read-only.',
    });
  });

  it('SET readonly = 1, max_threads = 2 applies readonly here and sends only the rest', async () => {
    const { session, fake } = await run('SET readonly = 1, max_threads = 2');
    expect(fake.calls.map((c) => c.sql)).toEqual(['SET max_threads = 2']);
    expect(session.state.readOnly).toBe(true);
    expect(session.state.settings).toEqual(new Map([['max_threads', '2']]));
  });

  it('SET of a setting the driver owns is QUERY_ERROR naming it, and sends nothing', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    await expect(session.execute("SET default_format = 'CSV'", collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
      message: 'The driver sets default_format itself.',
    });
    await expect(session.execute('SET param_p1 = 1', collect())).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
    expect(fake.calls).toHaveLength(0);
  });

  it('SET ROLE and SET ROLE DEFAULT change the role every request carries', async () => {
    const { session, fake } = await run('SET ROLE `analyst`');
    await session.execute('SELECT 1', collect());
    expect(fake.calls.at(-1)?.settings.role).toBe('analyst');
    await session.execute('SET ROLE DEFAULT', collect());
    await session.execute('SELECT 1', collect());
    expect(fake.calls.at(-1)?.settings).not.toHaveProperty('role');
    await expect(session.execute('SET ROLE a, b', collect())).rejects.toMatchObject({ code: 'QUERY_ERROR' });
  });

  it('SET DEFAULT ROLE goes to the server as it is', () => {
    expect(interceptOf('SET DEFAULT ROLE r TO u')).toBeNull();
  });

  it('refuses temporary tables with the hint, and transaction control, before sending anything (Review Focus 4)', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake);
    await expect(session.execute('CREATE TEMPORARY TABLE x (a UInt8)', collect())).rejects.toMatchObject({
      code: 'UNSUPPORTED',
      hint: 'Create a regular table, or use a subquery or WITH.',
    });
    for (const sql of ['BEGIN', 'BEGIN TRANSACTION', 'COMMIT', 'ROLLBACK', 'START TRANSACTION'])
      await expect(session.execute(sql, collect())).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(fake.calls).toHaveLength(0);
  });

  it('startup SQL’s SET becomes state, as any statement’s does', async () => {
    const fake = fakeClickhouse();
    const session = await connected(fake, { options: { settings: 'max_threads=4' } });
    await session.execute("SET session_timezone = 'Europe/Berlin'", collect());
    await session.execute('SELECT now()', collect());
    expect(fake.calls.at(-1)?.settings).toMatchObject({
      max_threads: '4',
      session_timezone: 'Europe/Berlin',
    });
  });
});

describe('SessionState.requestSettings', () => {
  const state = (overrides: Partial<ConstructorParameters<typeof SessionState>[0]> = {}) =>
    new SessionState({
      database: 'db',
      settings: new Map([['max_threads', '4']]),
      readOnly: false,
      profileReadOnly: 0,
      readsAtReadonly: true,
      outsideFunctions: new Set(),
      ...overrides,
    });

  it('adds readonly = 2 for reads and in read-only sessions, unless the profile has it or forbids it', () => {
    expect(state().requestSettings({ a: '1' }, 'read')).toEqual({
      database: 'db',
      max_threads: '4',
      a: '1',
      readonly: '2',
    });
    expect(state().requestSettings({}, 'other')).not.toHaveProperty('readonly');
    expect(state({ readOnly: true }).requestSettings({}, 'other').readonly).toBe('2');
    expect(state({ profileReadOnly: 2 }).requestSettings({}, 'read')).not.toHaveProperty('readonly');
    expect(state({ readsAtReadonly: false }).requestSettings({}, 'read')).not.toHaveProperty('readonly');
  });
});

describe('unquote', () => {
  it('reads ClickHouse’s quoting', () => {
    expect(unquote("'a\\'b'")).toBe("a'b");
    expect(unquote("'it''s'")).toBe("it's");
    expect(unquote("'a\\nb\\x41'")).toBe('a\nbA');
    expect(unquote('`a``b`')).toBe('a`b');
    expect(unquote('"a\\"b"')).toBe('a"b');
    expect(unquote("‘it's’")).toBe("it's");
    expect(unquote('$t$x$t$')).toBe('x');
    expect(unquote('plain')).toBe('plain');
  });
});
