import type { ConsoleEntry } from '@suite/contracts';
import {
  createFakeDriver,
  reportStatement,
  type DriverSession,
  type ExecuteOptions,
  type IntrospectOptions,
} from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createManagedSession, type SlotTools } from '#core/runtime/managed-session';
import { recordingEvents } from './fakes';

/** A write the FakeDriver understands (it refuses writes on a read-only session). */
const write = (n: number): string =>
  `CREATE SCHEMA s${n}\n-- fake:${JSON.stringify({ op: 'createSchema', name: `s${n}` })}`;

const params = {
  host: null,
  port: null,
  socketPath: null,
  user: 'alice',
  password: 'pw',
  database: 'postgres',
  file: null,
  ssl: { mode: 'disable' as const, ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'App',
  connectTimeoutMs: 1000,
  statementTimeoutMs: null,
};

function opts(rows: unknown[][] = []): ExecuteOptions & { origin: 'editor' } {
  return {
    origin: 'editor',
    signal: new AbortController().signal,
    batchSize: 100,
    onColumns: () => undefined,
    onRows: (batch) => {
      rows.push(...batch);
      return Promise.resolve();
    },
  };
}

async function setup(key: 'tab:t1' | 'meta' = 'tab:t1') {
  const fake = createFakeDriver();
  const events = recordingEvents();
  /** Server facts each new driver session adds to the fake's own (MySQL's sql_mode, say); a test changes them. */
  const facts: Record<string, unknown> = { sqlMode: 'A' };
  const connect = async (): Promise<DriverSession> => {
    const driver = await fake.descriptor.connect(params, new AbortController().signal);
    return Object.assign(driver, { server: { ...driver.server, ...facts } });
  };
  const first = await connect();
  const session = createManagedSession({
    connectionId: 'conn-1',
    key,
    database: 'postgres',
    driver: first,
    connect,
    createDialect: (server) => fake.descriptor.createDialect(server),
    events,
  });
  const entries = () => events.of('console.entry').map((e) => e.payload as ConsoleEntry);
  return { fake, events, session, entries, facts, first };
}

describe('managed session', () => {
  it('records one console.entry per statement with origin, duration, status and row counts', async () => {
    const { session, entries } = await setup();
    const rows: unknown[][] = [];
    const result = await session.execute('SELECT 1 AS a', opts(rows));
    expect(result.returnedRows).toBe(true);
    expect(rows).toHaveLength(1);
    expect(entries()).toEqual([
      expect.objectContaining({
        connectionId: 'conn-1',
        sessionKey: 'tab:t1',
        origin: 'editor',
        sql: 'SELECT 1 AS a',
        status: 'ok',
        rowCount: 1,
        rowsAffected: null,
        error: null,
        durationMs: expect.any(Number) as number,
        startedAt: expect.any(String) as string,
      }),
    ]);
  });

  it('records errors and cancellations, and rejects with a SuiteError', async () => {
    const { session, entries } = await setup();
    await expect(session.execute('NONSENSE', opts())).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    const controller = new AbortController();
    controller.abort();
    await expect(session.execute('SELECT 1', { ...opts(), signal: controller.signal })).rejects.toMatchObject(
      {
        code: 'CANCELLED',
      },
    );
    expect(entries().map((e) => [e.status, e.error !== null])).toEqual([
      ['error', true],
      ['cancelled', true],
    ]);
  });

  it('wraps an unknown driver error without leaking its text', async () => {
    const { session, fake } = await setup();
    const driver = (session as unknown as { driver: DriverSession }).driver;
    driver.execute = () => Promise.reject(new Error('password=hunter2 exploded'));
    void fake;
    const failure = session.execute('SELECT 1', opts());
    await expect(failure).rejects.toMatchObject({ code: 'INTERNAL' });
    await expect(failure).rejects.not.toThrow(/hunter2/);
  });

  it('records each introspection statement under its label, with origin app (SQL-12)', async () => {
    const { session, entries } = await setup('meta');
    const names = await session.introspect('List databases', (i) => i.databases());
    expect(names).toEqual(['postgres']);
    expect(entries()).toEqual([
      expect.objectContaining({
        origin: 'app',
        sessionKey: 'meta',
        sql: "-- List databases\nSELECT fake_introspect('databases')",
        status: 'ok',
        rowCount: 1,
        rowsAffected: null,
        error: null,
      }),
    ]);
  });

  it('records every statement of a multi-call introspection', async () => {
    const { session, entries } = await setup('meta');
    await session.introspect('Objects in public', async (i) => {
      await i.schemas('postgres');
      return i.objects({ database: 'postgres', schema: 'public' }, ['table']);
    });
    expect(entries().map((e) => e.sql)).toEqual([
      "-- Objects in public\nSELECT fake_introspect('schemas')",
      "-- Objects in public\nSELECT fake_introspect('objects')",
    ]);
  });

  it('records the label alone when the driver reports no statements', async () => {
    const { session, entries } = await setup('meta');
    session.driver.introspector.databases = () => Promise.resolve(['x']);
    await session.introspect('List databases', (i) => i.databases());
    expect(entries()).toEqual([expect.objectContaining({ sql: '-- List databases', status: 'ok' })]);
  });

  it('records a failed introspection statement once, as an error', async () => {
    const { session, entries } = await setup('meta');
    const ref = {
      connectionId: 'conn-1',
      database: 'postgres',
      schema: 'public',
      name: 'nope',
      kind: 'table' as const,
    };
    await expect(session.introspect('Structure of nope', (i) => i.table(ref))).rejects.toBeDefined();
    expect(entries()).toEqual([
      expect.objectContaining({
        sql: "-- Structure of nope\nSELECT fake_introspect('table')",
        status: 'error',
        error: expect.any(String) as string,
      }),
    ]);
  });

  it('keeps an unknown driver error out of introspection entries', async () => {
    const { session, entries } = await setup('meta');
    session.driver.introspector.databases = (o) =>
      reportStatement(
        o,
        'SELECT datname FROM pg_database',
        () => Promise.reject(new Error('password=hunter2')),
        () => 0,
      );
    await expect(session.introspect('List databases', (i) => i.databases())).rejects.toMatchObject({
      code: 'INTERNAL',
    });
    expect(entries()).toHaveLength(1);
    expect(JSON.stringify(entries())).not.toMatch(/hunter2/);
  });

  it('records database and schema switches with origin app (SQL-12)', async () => {
    const { session, entries } = await setup();
    Object.assign(session.driver, { useDatabase: () => Promise.resolve() });
    await session.useDatabase('shop');
    await session.setSchema('public');
    expect(entries()).toEqual([
      expect.objectContaining({
        origin: 'app',
        sessionKey: 'tab:t1',
        sql: '-- Use database shop',
        status: 'ok',
      }),
      expect.objectContaining({
        origin: 'app',
        sessionKey: 'tab:t1',
        sql: '-- Set schema public',
        status: 'ok',
      }),
    ]);
  });

  it('records a failed switch as an error entry', async () => {
    const { session, entries } = await setup();
    await expect(session.useDatabase('shop')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(entries()).toEqual([
      expect.objectContaining({ origin: 'app', sql: '-- Use database shop', status: 'error' }),
    ]);
  });

  it('is busy while a statement runs, and runs concurrent statements one after the other', async () => {
    const { session } = await setup();
    const order: string[] = [];
    const first = session.execute('SELECT fake_sleep(0.02)', opts()).then(() => order.push('first'));
    expect(session.state().busy).toBe(true);
    const second = session.execute('SELECT 2 AS b', opts()).then(() => order.push('second'));
    await Promise.all([first, second]);
    expect(order).toEqual(['first', 'second']);
    expect(session.state().busy).toBe(false);
  });

  it('follows the driver’s transaction state', async () => {
    const { session } = await setup();
    expect(session.state()).toMatchObject({ transaction: 'idle', open: true, sessionKey: 'tab:t1' });
    await session.execute('BEGIN', opts());
    expect(session.state().transaction).toBe('active');
    expect(session.isIdle()).toBe(false);
    await session.execute('COMMIT', opts());
    expect(session.state().transaction).toBe('idle');
    expect(session.isIdle()).toBe(true);
  });

  it('reconnects an idle session whose connection dropped, on next use', async () => {
    const { session, fake } = await setup();
    fake.server.dropAllSessions();
    await expect(session.execute('SELECT 1 AS a', opts())).resolves.toMatchObject({ returnedRows: true });
  });

  it('reports CONNECTION_LOST (transaction rolled back) for a session lost inside a transaction', async () => {
    const { session, fake } = await setup();
    await session.execute('BEGIN', opts());
    fake.server.dropAllSessions();
    await expect(session.execute('SELECT 1', opts())).rejects.toMatchObject({
      code: 'CONNECTION_LOST',
      message: expect.stringContaining('transaction rolled back') as string,
    });
    // The loss was reported once; the next statement gets a fresh connection.
    await expect(session.execute('SELECT 1 AS a', opts())).resolves.toMatchObject({ returnedRows: true });
  });

  // #442's note: a driver session the client sees as dead may still hold a transaction and locks on the server.
  it('closes a dead driver session before it reconnects, so the server ends it', async () => {
    const { session, fake, first } = await setup();
    first.isAlive = () => false;
    await expect(session.execute('SELECT 1 AS a', opts())).resolves.toMatchObject({ returnedRows: true });
    expect(fake.server.openSessions()).toBe(1);
  });

  it('closes a driver session lost inside a transaction when it reports the loss', async () => {
    const { session, fake, first } = await setup();
    await session.execute('BEGIN', opts());
    first.isAlive = () => false;
    await expect(session.execute('SELECT 1', opts())).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(fake.server.openSessions()).toBe(0);
    await expect(session.execute('SELECT 1 AS a', opts())).resolves.toMatchObject({ returnedRows: true });
    expect(fake.server.openSessions()).toBe(1);
  });

  it('never re-sends a statement that fails mid-flight with a lost connection', async () => {
    const { session, fake } = await setup();
    const sent: string[] = [];
    fake.server.failures.execute = (sql) => (sent.push(sql), null);
    const running = session.execute('SELECT fake_sleep(0.05)', opts());
    await new Promise((resolve) => setTimeout(resolve, 10));
    fake.server.dropAllSessions();
    await expect(running).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
    expect(sent).toEqual(['SELECT fake_sleep(0.05)']);
  });

  it('refuses app SQL written before a reconnect brought other server facts, never sending it (ROB-100)', async () => {
    const { session, fake, facts, entries } = await setup();
    const sent: string[] = [];
    fake.server.failures.execute = (sql) => (sent.push(sql), null);
    // Written for sql_mode A; before it runs, the connection drops and comes back with the server's new global mode.
    const refused = session.execute('SELECT 1 AS a', { ...opts(), origin: 'app' });
    fake.server.dropAllSessions();
    facts.sqlMode = 'B';
    await expect(refused).rejects.toMatchObject({ code: 'QUERY_ERROR', retryable: true });
    expect(sent).toEqual([]);
    expect(entries().at(-1)).toMatchObject({ origin: 'app', sql: 'SELECT 1 AS a', status: 'error' });
    // Queued now, it is written for the facts it runs on.
    await expect(session.execute('SELECT 1 AS a', { ...opts(), origin: 'app' })).resolves.toMatchObject({
      returnedRows: true,
    });
    expect(sent).toEqual(['SELECT 1 AS a']);
  });

  it("runs app SQL after a reconnect with equal facts, and the user's own SQL whatever the facts", async () => {
    const { session, fake, facts } = await setup();
    const equal = session.execute('SELECT 1 AS a', { ...opts(), origin: 'app' });
    fake.server.dropAllSessions();
    await expect(equal).resolves.toMatchObject({ returnedRows: true });
    const users = session.execute('SELECT 1 AS a', opts());
    fake.server.dropAllSessions();
    facts.sqlMode = 'B';
    await expect(users).resolves.toMatchObject({ returnedRows: true });
  });

  it('closes, rolling back or committing first', async () => {
    const { session, fake } = await setup();
    await session.execute('BEGIN', opts());
    const sent: string[] = [];
    fake.server.failures.execute = (sql) => (sent.push(sql), null);
    await session.close('rollback');
    expect(sent).toEqual(['ROLLBACK']);
    expect(session.state()).toMatchObject({ open: false, transaction: 'idle' });
    expect(fake.server.openSessions()).toBe(0);
  });
});

// WP 5.9 PR C: several driver calls in one queue slot (EXPLAIN ANALYZE inside a transaction it rolls back).
describe('managed session: exclusive', () => {
  const signal = new AbortController().signal;
  /** Runs `sql` on the driver as one reported statement, as a driver's own call does. */
  const reported = (driver: DriverSession, o: IntrospectOptions, sql: string) =>
    reportStatement(
      o,
      sql,
      () => driver.execute(sql, opts()),
      () => 1,
    );

  it('exclusive runs after queued statements and before later ones', async () => {
    const { session } = await setup();
    const order: string[] = [];
    const first = session.execute('SELECT fake_sleep(0.02)', opts()).then(() => order.push('first'));
    const slot = session.exclusive('editor', async (driver, { exec }) => {
      order.push('slot');
      await exec('SELECT fake_sleep(0.02)', signal);
      await driver.execute('SELECT 1 AS a', opts());
      order.push('slot end');
    });
    const last = session.execute('SELECT 2 AS b', opts()).then(() => order.push('last'));
    expect(session.state().busy).toBe(true);
    await Promise.all([first, slot, last]);
    expect(order).toEqual(['first', 'slot', 'slot end', 'last']);
    expect(session.state().busy).toBe(false);
  });

  it('reported statements become console entries with the origin', async () => {
    const { session, entries } = await setup();
    const value = await session.exclusive('editor', (driver, { opts: o }) =>
      reported(driver, o, 'SELECT 1 AS a').then(() => 'planned'),
    );
    expect(value).toBe('planned');
    expect(entries()).toEqual([
      expect.objectContaining({
        origin: 'editor',
        sessionKey: 'tab:t1',
        sql: 'SELECT 1 AS a',
        status: 'ok',
        rowCount: 1,
        rowsAffected: null,
        error: null,
      }),
    ]);
  });

  it('exec statements are recorded too, in the order they ran', async () => {
    const { session, entries } = await setup();
    await session.exclusive('editor', async (driver, { opts: o, exec }) => {
      await exec('BEGIN', signal);
      await reported(driver, o, 'SELECT 1 AS a');
      await exec('ROLLBACK', signal);
    });
    expect(entries().map((e) => [e.origin, e.sql, e.status])).toEqual([
      ['editor', 'BEGIN', 'ok'],
      ['editor', 'SELECT 1 AS a', 'ok'],
      ['editor', 'ROLLBACK', 'ok'],
    ]);
  });

  it('reads the transaction state afterwards, as execute does', async () => {
    const { session } = await setup();
    await session.exclusive('editor', (_driver, { exec }) => exec('BEGIN', signal));
    expect(session.state().transaction).toBe('active');
    expect(session.isIdle()).toBe(false);
  });

  it('records a failed exec as an error, and keeps an unknown driver error out of the entries', async () => {
    const { session, entries, fake } = await setup();
    fake.server.failures.execute = (sql) =>
      sql === 'BEGIN' ? { code: 'QUERY_ERROR', message: 'syntax error', retryable: false } : null;
    await expect(session.exclusive('editor', (_d, { exec }) => exec('BEGIN', signal))).rejects.toMatchObject({
      code: 'QUERY_ERROR',
    });
    expect(entries()).toEqual([
      expect.objectContaining({ origin: 'editor', sql: 'BEGIN', status: 'error', error: 'syntax error' }),
    ]);

    fake.server.failures.execute = null;
    await expect(
      session.exclusive('editor', (driver, { opts: o }) =>
        reportStatement(
          o,
          'EXPLAIN SELECT 1',
          () => Promise.reject(new Error('password=hunter2')),
          () => 0,
        ),
      ),
    ).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(entries()).toHaveLength(2);
    expect(JSON.stringify(entries())).not.toMatch(/hunter2/);
  });

  it('a lost connection inside a transaction rejects as execute does', async () => {
    const { session, fake } = await setup();
    await session.execute('BEGIN', opts());
    fake.server.dropAllSessions();
    let ran = false;
    await expect(
      session.exclusive('editor', () => {
        ran = true;
        return Promise.resolve();
      }),
    ).rejects.toMatchObject({
      code: 'CONNECTION_LOST',
      message: expect.stringContaining('transaction rolled back') as string,
    });
    expect(ran).toBe(false);

    // Lost while the slot runs, inside a transaction: reported once, never retried.
    await session.execute('BEGIN', opts());
    await expect(
      session.exclusive('editor', (driver) => {
        fake.server.dropAllSessions();
        return driver.execute('SELECT 1 AS a', opts());
      }),
    ).rejects.toMatchObject({
      code: 'CONNECTION_LOST',
      message: expect.stringContaining('transaction rolled back') as string,
    });
    await expect(session.execute('SELECT 1 AS a', opts())).resolves.toMatchObject({ returnedRows: true });
  });

  // Review of #139: the scrub covers every statement whose error isn't known to be mapped.
  const SECRET = 'dsn=postgres://u:hunter2@h';
  /** Makes the driver fail `sql` with an error it didn't map, holding a secret. */
  function failUnmapped(session: Awaited<ReturnType<typeof setup>>['session'], sql: string): void {
    const execute = session.driver.execute.bind(session.driver);
    session.driver.execute = (text, o) =>
      text === sql ? Promise.reject(new Error(SECRET)) : execute(text, o);
  }

  it('an unmapped exec error the caller swallows never reaches the console; a mapped one keeps its text', async () => {
    const { session, entries, fake } = await setup();
    failUnmapped(session, 'BEGIN');
    fake.server.failures.execute = (sql) =>
      sql === 'SAVEPOINT x' ? { code: 'QUERY_ERROR', message: 'no transaction', retryable: false } : null;
    await session.exclusive('editor', async (_driver, { exec }) => {
      await exec('BEGIN', signal).catch(() => undefined);
      await exec('SAVEPOINT x', signal).catch(() => undefined);
    });
    expect(entries().map((e) => [e.sql, e.status, e.error])).toEqual([
      ['BEGIN', 'error', 'The database driver failed unexpectedly'],
      ['SAVEPOINT x', 'error', 'no transaction'],
    ]);
    expect(JSON.stringify(entries())).not.toContain('hunter2');
  });

  it('an unmapped driver error followed by a mapped failure is scrubbed; the mapped one stays', async () => {
    const { session, entries, fake } = await setup();
    fake.server.failures.execute = (sql) =>
      sql === 'ROLLBACK' ? { code: 'QUERY_ERROR', message: 'rollback failed', retryable: false } : null;
    await expect(
      session.exclusive('editor', async (_driver, { opts: o, exec }) => {
        try {
          await reportStatement(
            o,
            'EXPLAIN ANALYZE SELECT 1',
            () => Promise.reject(new Error(SECRET)),
            () => 0,
          );
        } finally {
          await exec('ROLLBACK', signal);
        }
      }),
    ).rejects.toMatchObject({ code: 'QUERY_ERROR', message: 'rollback failed' });
    expect(entries().map((e) => [e.sql, e.status, e.error])).toEqual([
      ['EXPLAIN ANALYZE SELECT 1', 'error', 'The database driver failed unexpectedly'],
      ['ROLLBACK', 'error', 'rollback failed'],
    ]);
    expect(JSON.stringify(entries())).not.toContain('hunter2');
  });

  it('exec throws once its slot has ended, and sends nothing', async () => {
    const { session, fake } = await setup();
    let late: SlotTools['exec'] | null = null;
    await session.exclusive('editor', (_driver, { exec }) => {
      late = exec;
      return Promise.resolve();
    });
    const sent: string[] = [];
    fake.server.failures.execute = (sql) => (sent.push(sql), null);
    await expect(late!('SELECT 1 AS a', signal)).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(sent).toEqual([]);
  });

  it('onStart tells a call when it reaches the driver, and onDriver() holds until it settles', async () => {
    const { session } = await setup();
    const seen: string[] = [];
    let first: (() => boolean) | null = null;
    let second: (() => boolean) | null = null;
    const running = session.execute('SELECT fake_sleep(0.03)', {
      ...opts(),
      onStart: (onDriver) => ((first = onDriver), seen.push('execute')),
    });
    const slot = session.exclusive(
      'editor',
      () => {
        seen.push('slot runs');
        return Promise.resolve();
      },
      { onStart: (onDriver) => ((second = onDriver), seen.push('exclusive')) },
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(seen).toEqual(['execute']);
    expect(first!()).toBe(true);
    expect(second).toBeNull();
    await Promise.all([running, slot]);
    expect(seen).toEqual(['execute', 'exclusive', 'slot runs']);
    expect(first!()).toBe(false);
    expect(second!()).toBe(false);
  });
});

// C2 gap 18 (SAFE-3, spec 01 §4.5 item 6): switching a connection to read-only reaches its open sessions.
describe('managed session: read-only follows the connection', () => {
  /** A session whose desired read-only mode is `mode.on`; SET statements are recorded, not run. */
  async function readOnlySetup(
    statements: ((on: boolean, openedReadOnly: boolean) => string[] | null) | null,
    initialReadOnly?: boolean,
    startOn = false,
  ) {
    const fake = createFakeDriver();
    const events = recordingEvents();
    const mode = { on: startOn };
    const sent: string[] = [];
    const connects: boolean[] = [];
    const connect = async (): Promise<DriverSession> => {
      connects.push(mode.on);
      const driver = await fake.descriptor.connect(
        { ...params, readOnly: mode.on },
        new AbortController().signal,
      );
      const execute = driver.execute.bind(driver);
      driver.execute = (sql, o) => {
        sent.push(sql);
        return sql.startsWith('SET ')
          ? Promise.resolve({ returnedRows: false, rowsAffected: null, command: 'SET', lastInsertId: null })
          : execute(sql, o);
      };
      return driver;
    };
    const session = createManagedSession({
      connectionId: 'conn-1',
      key: 'tab:t1',
      database: 'postgres',
      driver: await connect(),
      connect,
      createDialect: (server) => fake.descriptor.createDialect(server),
      events,
      readOnly: () => mode.on,
      readOnlyStatements: statements,
      ...(initialReadOnly === undefined ? {} : { initialReadOnly }),
    });
    const entries = () => events.of('console.entry').map((e) => e.payload as ConsoleEntry);
    return { fake, mode, sent, connects, session, entries };
  }

  it("runs the engine's statements before the next statement, once per switch", async () => {
    const env = await readOnlySetup((on) => [on ? 'SET RO' : 'SET RW']);
    await env.session.execute('SELECT 1 AS a', opts());
    env.mode.on = true;
    await env.session.execute('SELECT 1 AS a', opts());
    await env.session.execute('SELECT 1 AS a', opts());
    env.mode.on = false;
    await env.session.execute('SELECT 1 AS a', opts());
    expect(env.sent).toEqual([
      'SELECT 1 AS a',
      'SET RO',
      'SELECT 1 AS a',
      'SELECT 1 AS a',
      'SET RW',
      'SELECT 1 AS a',
    ]);
    expect(env.connects).toEqual([false]);
    expect(env.entries().find((e) => e.sql === 'SET RO')).toMatchObject({ origin: 'app', status: 'ok' });
  });

  it('waits for the end of a transaction before switching, so a rollback cannot undo it (review I1)', async () => {
    const env = await readOnlySetup((on) => [on ? 'SET RO' : 'SET RW']);
    await env.session.execute('BEGIN', opts());
    env.mode.on = true;
    await env.session.execute('SELECT 1 AS a', opts());
    await env.session.execute('ROLLBACK', opts());
    await env.session.execute('SELECT 1 AS a', opts());
    expect(env.sent).toEqual(['BEGIN', 'SELECT 1 AS a', 'ROLLBACK', 'SET RO', 'SELECT 1 AS a']);
  });

  it('starts from the read-only mode its driver was connected with (review I3)', async () => {
    // The level turned read-only while the driver was connecting writable.
    const env = await readOnlySetup((on) => [on ? 'SET RO' : 'SET RW'], false, true);
    await env.session.execute('SELECT 1 AS a', opts());
    expect(env.sent).toEqual(['SET RO', 'SELECT 1 AS a']);
  });

  it('switches by statement when it can, and reconnects only when the engine says so (review I2)', async () => {
    // Opened read-only (SQLite opens the file read-only): only a reconnect makes it writable; after that, a
    // statement switches it.
    const env = await readOnlySetup(
      (on, opened) => (on ? ['SET RO'] : opened ? null : ['SET RW']),
      true,
      true,
    );
    env.mode.on = false;
    await env.session.execute('SELECT 1 AS a', opts());
    env.mode.on = true;
    await env.session.execute('SELECT 1 AS a', opts());
    env.mode.on = false;
    await env.session.execute('SELECT 1 AS a', opts());
    expect(env.connects).toEqual([true, false]);
    expect(env.sent).toEqual(['SELECT 1 AS a', 'SET RO', 'SELECT 1 AS a', 'SET RW', 'SELECT 1 AS a']);
  });

  it('reconnects for engines without such statements, but not inside a transaction', async () => {
    const env = await readOnlySetup(null);
    await env.session.execute('BEGIN', opts());
    env.mode.on = true;
    await env.session.execute(write(1), opts());
    expect(env.connects).toEqual([false]);
    await env.session.execute('COMMIT', opts());
    // The next statement runs on a session reconnected read-only.
    await expect(env.session.execute(write(2), opts())).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(env.connects).toEqual([false, true]);
    expect(env.fake.server.openSessions()).toBe(1);
  });
});
