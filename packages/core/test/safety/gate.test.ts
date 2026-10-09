import type { ConfirmationRequired, ConnectionConfig } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createMemoryStore } from '../../src';
import { createSafetyGate, summarize } from '../../src/runtime/safety';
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
