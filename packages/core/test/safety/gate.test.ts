import type { ConfirmationRequired, ConnectionConfig } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { createMemoryStore } from '#core/index';
import { createSafetyGate, dialectFromEngine, engineDialect, summarize } from '#core/runtime/safety';
import { createDriverRegistry } from '#core/server/drivers';
import { connectionConfig } from '../runtime/fakes';

// The safety gate (spec 01 §4.5, 02 §6.3; acceptance criterion 2): check, confirmationFor and their tokens.

function setup(config: Partial<Omit<ConnectionConfig, 'storedSecrets'>> = {}) {
  let at = Date.parse('2026-10-09T10:00:00Z');
  const store = createMemoryStore();
  store.connections.save(connectionConfig({ safeMode: 'confirmWrites', ...config }));
  const now = () => new Date(at);
  const gate = createSafetyGate({ store, now });
  return { store, gate, now, advance: (ms: number) => (at += ms) };
}

const DELETE = summarize('DELETE FROM t WHERE id = 1', 'generic');
const SELECT = summarize('SELECT 1', 'generic');
const input = (overrides: Partial<Parameters<ReturnType<typeof createSafetyGate>['check']>[0]> = {}) => ({
  connectionId: 'conn-1',
  sessionKey: 'tab:t1' as const,
  statements: DELETE,
  origin: 'editor' as const,
  ...overrides,
});

async function confirmation(gate: ReturnType<typeof createSafetyGate>, overrides = {}) {
  const result = await gate.check(input(overrides));
  if (!('token' in result)) throw new Error('expected a confirmation');
  return result;
}

describe('summarize', () => {
  it('splits and classifies with offsets in the text', () => {
    expect(summarize('SELECT 1; DROP TABLE t', 'generic')).toMatchObject([
      { index: 0, sql: 'SELECT 1', start: 0, end: 8, classification: { kind: 'read' } },
      {
        index: 1,
        sql: 'DROP TABLE t',
        start: 10,
        end: 22,
        classification: { kind: 'ddl', destructive: true },
      },
    ]);
  });
});

describe('effectiveLevel', () => {
  it('reads the connection, else the environment default, and NOT_FOUND for unknown ids', () => {
    expect(setup().gate.effectiveLevel('conn-1')).toEqual({ level: 'confirmWrites', source: 'connection' });
    const { gate, store } = setup({ safeMode: 'default', environment: 'production' });
    expect(gate.effectiveLevel('conn-1')).toEqual({
      level: store.settings.get()['safety.defaultLevels'].production,
      source: 'environmentDefault',
    });
    expect(() => gate.effectiveLevel('nope')).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
  });
});

describe('check', () => {
  it('allows what the level allows', async () => {
    const { gate } = setup();
    await expect(gate.check(input({ statements: SELECT }))).resolves.toEqual({ allowed: true });
  });

  it('asks for confirmation with everything the dialog needs', async () => {
    const { gate } = setup({ name: 'Orders', environment: 'staging' });
    const result = await confirmation(gate);
    expect(result.token).toMatch(/\S{20,}/);
    expect({ ...result, token: 'T' }).toEqual({
      status: 'needsConfirmation',
      token: 'T',
      level: 'confirmWrites',
      environment: 'staging',
      connectionName: 'Orders',
      statements: DELETE,
      requireTypedName: false,
    } satisfies ConfirmationRequired);
  });

  it('requires the typed name for destructive statements on production with the setting on', async () => {
    const { gate, store } = setup({ environment: 'production', safeMode: 'confirmDestructive' });
    const drop = summarize('DROP TABLE t', 'generic');
    expect((await confirmation(gate, { statements: drop })).requireTypedName).toBe(true);
    store.settings.set('safety.typedConfirmationForProduction', false);
    expect((await confirmation(gate, { statements: drop })).requireTypedName).toBe(false);
  });

  it('allows the confirmed statements once with the token', async () => {
    const { gate } = setup();
    const { token } = await confirmation(gate);
    await expect(gate.check(input({ confirmationToken: token }))).resolves.toEqual({ allowed: true });
    await expect(gate.check(input({ confirmationToken: token }))).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('rejects a token after 5 minutes', async () => {
    const { gate, advance } = setup();
    const { token } = await confirmation(gate);
    advance(5 * 60 * 1000 + 1);
    await expect(gate.check(input({ confirmationToken: token }))).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('rejects a token used for other statements, session, connection or level', async () => {
    const { gate, store } = setup();
    store.connections.save(connectionConfig({ id: 'conn-2', safeMode: 'confirmWrites' }));
    const cases: [string, Record<string, unknown>][] = [
      ['statements', { statements: summarize('DELETE FROM t WHERE id = 2', 'generic') }],
      ['session', { sessionKey: 'tab:t2' }],
      ['connection', { connectionId: 'conn-2' }],
    ];
    for (const [, other] of cases) {
      const { token } = await confirmation(gate);
      await expect(gate.check(input({ ...other, confirmationToken: token }))).rejects.toMatchObject({
        code: 'CONFIRMATION_INVALID',
      });
    }
    const { token } = await confirmation(gate);
    store.connections.save({ ...store.connections.get('conn-1')!, safeMode: 'confirmAll' });
    await expect(gate.check(input({ confirmationToken: token }))).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });

  it('rejects writes on a read-only connection, and from the app origin', async () => {
    await expect(setup({ safeMode: 'readOnly' }).gate.check(input())).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await expect(setup({ safeMode: 'off' }).gate.check(input({ origin: 'app' }))).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
  });

  it('does not accept a token from another gate (a new key per process)', async () => {
    const a = setup();
    const b = createSafetyGate({ store: a.store, now: a.now });
    const { token } = await confirmation(a.gate);
    await expect(b.check(input({ confirmationToken: token }))).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
  });
});

describe('confirmationFor', () => {
  it('returns null when allowed, a confirmation whose token check accepts, or throws READ_ONLY_VIOLATION', async () => {
    const { gate } = setup();
    expect(gate.confirmationFor(input({ statements: SELECT, origin: 'grid' }))).toBeNull();
    const confirm = gate.confirmationFor(input({ origin: 'grid' }));
    expect(confirm).toMatchObject({ status: 'needsConfirmation', level: 'confirmWrites' });
    await expect(gate.check(input({ origin: 'grid', confirmationToken: confirm!.token }))).resolves.toEqual({
      allowed: true,
    });
    expect(() => setup({ safeMode: 'readOnly' }).gate.confirmationFor(input())).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
  });
});

describe('SQLite statements that open or write files (ROB-124)', () => {
  it('are refused at the most permissive level, with or without a token, and by confirmationFor', async () => {
    const { gate } = setup({ engine: 'sqlite', safeMode: 'off' });
    const refused = {
      code: 'UNSUPPORTED',
      message:
        "SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.",
    };
    const attach = input({ statements: summarize("SELECT 1; ATTACH 'x' AS y", 'sqlite') });
    await expect(gate.check(attach)).rejects.toMatchObject(refused);
    await expect(gate.check({ ...attach, confirmationToken: 'T' })).rejects.toMatchObject(refused);
    expect(() => gate.confirmationFor(input({ statements: summarize("VACUUM INTO 'x'", 'sqlite') }))).toThrow(
      expect.objectContaining(refused),
    );
    await expect(gate.check(input({ statements: summarize('VACUUM', 'sqlite') }))).resolves.toEqual({
      allowed: true,
    });
  });
});

describe('origin startup', () => {
  const LEVELS = ['off', 'confirmDestructive', 'confirmWrites', 'confirmAll', 'readOnly'] as const;
  const startup = (sql: string, dialect: Parameters<typeof summarize>[1]) =>
    input({ origin: 'startup', statements: summarize(sql, dialect) });

  it('allows a session setting at every level without asking', async () => {
    for (const safeMode of LEVELS) {
      const { gate } = setup({ safeMode, engine: 'postgres' });
      await expect(gate.check(startup('SET search_path = app', 'postgres'))).resolves.toEqual({
        allowed: true,
      });
      expect(gate.confirmationFor(startup('SET search_path = app', 'postgres'))).toBeNull();
    }
  });

  it('rejects a write, RESET ALL and, on a MySQL connection, SET GLOBAL at every level', async () => {
    for (const safeMode of LEVELS) {
      const pg = setup({ safeMode, engine: 'postgres' }).gate;
      for (const sql of ['INSERT INTO t VALUES (1)', 'RESET ALL'])
        await expect(pg.check(startup(sql, 'postgres'))).rejects.toMatchObject({
          code: 'READ_ONLY_VIOLATION',
        });
      const mysql = setup({ safeMode, engine: 'mysql' }).gate;
      await expect(mysql.check(startup('SET GLOBAL x = 1', 'mysql'))).rejects.toMatchObject({
        code: 'READ_ONLY_VIOLATION',
      });
    }
  });

  it('judges by the dialectOf dep, else by the engine id, else generic', async () => {
    // SET GLOBAL is a server change only under a MySQL dialect.
    const sql = summarize('SET GLOBAL x = 1', 'generic');
    const run = (deps: { dialectOf?: (c: ConnectionConfig) => 'mysql' | 'generic' }, engine: string) => {
      const store = createMemoryStore();
      store.connections.save(connectionConfig({ engine, safeMode: 'off' }));
      return createSafetyGate({ store, ...deps }).check(input({ origin: 'startup', statements: sql }));
    };
    await expect(run({ dialectOf: () => 'mysql' }, 'fake')).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await expect(run({}, 'mariadb')).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    await expect(run({}, 'fake')).resolves.toEqual({ allowed: true });
  });

  it('judges a libSQL connection with no driver at hand by the SQLite rules: ATTACH is refused (WP 5.7)', async () => {
    expect(dialectFromEngine({ engine: 'libsql' })).toBe('sqlite');
    const store = createMemoryStore();
    store.connections.save(connectionConfig({ engine: 'libsql', safeMode: 'off' }));
    const gate = createSafetyGate({ store });
    await expect(
      gate.check(input({ origin: 'editor', statements: summarize("ATTACH 'other.db' AS o", 'sqlite') })),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });

  it("engineDialect: the engine's driver's dialect, else the engine id's, else generic", () => {
    const fake = createFakeDriver({ engine: 'fake' });
    const drivers = createDriverRegistry([
      {
        ...fake.descriptor,
        createDialect: (server) => ({ ...fake.descriptor.createDialect(server), sqlToolsDialect: 'mysql' }),
      },
    ]);
    expect(engineDialect(drivers, 'fake')).toBe('mysql');
    expect(engineDialect(drivers, 'mariadb')).toBe('mariadb');
    expect(engineDialect(drivers, 'oracle')).toBe('generic');
    // WP 5.4: DuckDB's dialect even before its driver is registered.
    expect(engineDialect(drivers, 'duckdb')).toBe('duckdb');
    // WP 5.3: SQL Server's too.
    expect(engineDialect(drivers, 'sqlserver')).toBe('sqlserver');
  });
});

// WP 5.9: a caller's floor (EXPLAIN ANALYZE on a protected connection always asks).
describe('atLeast', () => {
  it('atLeast confirm asks for a read at confirmWrites, and at off', async () => {
    for (const safeMode of ['confirmWrites', 'off'] as const) {
      const { gate } = setup({ safeMode });
      await expect(gate.check(input({ statements: SELECT }))).resolves.toEqual({ allowed: true });
      const asked = await confirmation(gate, { statements: SELECT, atLeast: 'confirm' });
      expect(asked).toMatchObject({
        status: 'needsConfirmation',
        statements: SELECT,
        requireTypedName: false,
      });
      await expect(
        gate.check(input({ statements: SELECT, atLeast: 'confirm', confirmationToken: asked.token })),
      ).resolves.toEqual({ allowed: true });
      expect(gate.confirmationFor(input({ statements: SELECT }))).toBeNull();
      expect(gate.confirmationFor(input({ statements: SELECT, atLeast: 'confirm' }))).toMatchObject({
        status: 'needsConfirmation',
      });
    }
  });

  it('atLeast never loosens readOnly', async () => {
    const { gate } = setup({ safeMode: 'readOnly' });
    await expect(gate.check(input({ atLeast: 'confirm' }))).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    expect(() => gate.confirmationFor(input({ atLeast: 'confirm' }))).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
    // A read stays allowed on readOnly; atLeast still asks for it.
    await expect(confirmation(gate, { statements: SELECT, atLeast: 'confirm' })).resolves.toMatchObject({
      level: 'readOnly',
    });
  });

  it('atLeast is a no-op when the level already confirms', async () => {
    const { gate } = setup();
    const plain = await confirmation(gate);
    const raised = await confirmation(gate, { atLeast: 'confirm' });
    expect({ ...raised, token: '' }).toEqual({ ...plain, token: '' });
    await expect(gate.check(input({ atLeast: 'confirm', confirmationToken: plain.token }))).resolves.toEqual({
      allowed: true,
    });
    await expect(gate.check(input({ confirmationToken: raised.token }))).resolves.toEqual({ allowed: true });
  });
});
