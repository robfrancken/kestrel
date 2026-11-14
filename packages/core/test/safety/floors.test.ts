import {
  EnvironmentTagSchema,
  mergeFloors,
  SafeModeLevelSchema,
  SafetyOriginSchema,
  type ConnectionConfig,
  type SafetyFloor,
  type TeamOrigin,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { createMemoryStore } from '#core/index';
import { createSafetyGate, summarize } from '#core/runtime/safety';
import { connectionConfig } from '../runtime/fakes';
import {
  DECISIONS,
  MIX_ORDER,
  MIXES,
  ORIGINS_AFTER_SNAPSHOT,
  type SnapshotOrigin,
} from './decisions.snapshot';
import { startWithConnection } from './core';

// Team floors on the database applet's SQL gate (suite principles §4.3–§4.4, F3 Review Focus 3): without a floor
// every decision is today's; a floor only tightens, maps write and destructive statements to its rungs, and binds
// its tokens to the floor it was issued under.

type Floors = { floor: SafetyFloor; from: (TeamOrigin & { rungs: SafetyFloor })[] } | null;

function setup(config: Partial<Omit<ConnectionConfig, 'storedSecrets'>> = {}, initial: Floors = null) {
  const store = createMemoryStore();
  store.connections.save(connectionConfig({ safeMode: 'confirmWrites', ...config }));
  const floors = { current: initial };
  const gate = createSafetyGate({ store, floors: { floorForConnection: () => floors.current } });
  return { store, gate, floors };
}

const SHOP = { projectName: 'shop', environmentKey: 'production' };
const team = (floor: SafetyFloor): Floors => ({ floor, from: [{ ...SHOP, rungs: floor }] });

const input = (sql: string, origin: (typeof SafetyOriginSchema.options)[number] = 'editor') => ({
  connectionId: 'conn-1',
  sessionKey: 'tab:t1' as const,
  origin,
  statements: summarize(sql, 'generic'),
});

/** The gate's decision as the snapshot's letter: a allow, c confirm, t typed, r READ_ONLY_VIOLATION. */
function letter(
  gate: ReturnType<typeof createSafetyGate>,
  sql: string,
  origin: (typeof SafetyOriginSchema.options)[number],
) {
  try {
    const confirmation = gate.confirmationFor(input(sql, origin));
    if (confirmation === null) return 'a';
    return confirmation.requireTypedName ? 't' : 'c';
  } catch (error) {
    return (error as { code: string }).code === 'READ_ONLY_VIOLATION' ? 'r' : 'x';
  }
}

const SNAPSHOT_ORIGINS = SafetyOriginSchema.options.filter(
  (origin): origin is SnapshotOrigin => !(ORIGINS_AFTER_SNAPSHOT as readonly string[]).includes(origin),
);

describe('without a team floor the gate decides as before F3', () => {
  it('covers every origin: each one is in the snapshot or listed as added after it', () => {
    expect([...SNAPSHOT_ORIGINS, ...ORIGINS_AFTER_SNAPSHOT].sort()).toEqual(
      [...SafetyOriginSchema.options].sort(),
    );
    expect(Object.keys(DECISIONS.local.off).sort()).toEqual([...SNAPSHOT_ORIGINS].sort());
  });

  for (const environment of EnvironmentTagSchema.options)
    it(`every level × origin × statement mix in ${environment}`, () => {
      const seen: Record<string, Record<string, string>> = {};
      for (const level of SafeModeLevelSchema.options) {
        const { gate } = setup({ environment, safeMode: level });
        seen[level] = {};
        for (const origin of SNAPSHOT_ORIGINS)
          seen[level][origin] = MIX_ORDER.map((mix) => letter(gate, MIXES[mix], origin)).join('');
      }
      expect(seen).toEqual(DECISIONS[environment]);
    });
});

describe('a team floor on the SQL gate', () => {
  it('typed forces the typed name and names the team', async () => {
    const { gate } = setup(
      { environment: 'production', safeMode: 'confirmWrites' },
      team({ write: 'typed' }),
    );
    const result = await gate.check(input('UPDATE t SET a = 1 WHERE id = 1'));
    expect(result).toMatchObject({
      status: 'needsConfirmation',
      requireTypedName: true,
      teamFloor: { projectName: 'shop', environmentKey: 'production', rung: 'typed' },
    });
  });

  it('confirm or preview raises an allowed write to a confirmation', () => {
    for (const rung of ['confirm', 'preview'] as const) {
      const { gate } = setup({ environment: 'local', safeMode: 'off' }, team({ write: rung }));
      expect(gate.confirmationFor(input('UPDATE t SET a = 1 WHERE id = 1'))).toMatchObject({
        requireTypedName: false,
        teamFloor: { rung },
      });
    }
  });

  it('never touches reads, and allow adds nothing', () => {
    const { gate, floors } = setup(
      { environment: 'local', safeMode: 'off' },
      team({ write: 'block', destructive: 'block' }),
    );
    expect(gate.confirmationFor(input('SELECT 1'))).toBeNull();
    floors.current = team({ write: 'allow', destructive: 'allow' });
    expect(gate.confirmationFor(input('DROP TABLE t'))).toBeNull();
  });

  it('block rejects READ_ONLY_VIOLATION naming the Project environment, without prompting', () => {
    const { gate } = setup({ environment: 'production', safeMode: 'off' }, team({ write: 'block' }));
    expect(() => gate.confirmationFor(input('UPDATE t SET a = 1 WHERE id = 1'))).toThrow(
      expect.objectContaining({
        code: 'READ_ONLY_VIOLATION',
        hint: 'The project file of shop blocks this in production.',
      }),
    );
  });

  it('destructive statements need the floor’s destructive rung, and never less than its write rung', () => {
    const { gate, floors } = setup(
      { environment: 'staging', safeMode: 'off' },
      team({ destructive: 'typed' }),
    );
    expect(gate.confirmationFor(input('UPDATE t SET a = 1 WHERE id = 1'))).toBeNull();
    expect(gate.confirmationFor(input('DELETE FROM t'))).toMatchObject({ requireTypedName: true });
    expect(
      gate.confirmationFor(input('WITH d AS (DELETE FROM t WHERE id = 1 RETURNING *) SELECT * FROM d')),
    ).toMatchObject({ requireTypedName: true });
    floors.current = team({ write: 'block' });
    expect(() => gate.confirmationFor(input('DROP TABLE t'))).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
  });

  it('takes the strictest rung over the batch', () => {
    const { gate } = setup(
      { environment: 'local', safeMode: 'off' },
      team({ write: 'confirm', destructive: 'typed' }),
    );
    expect(
      gate.confirmationFor(input('SELECT 1; UPDATE t SET a = 1 WHERE id = 1; DROP TABLE t')),
    ).toMatchObject({
      requireTypedName: true,
      teamFloor: { rung: 'typed' },
    });
  });

  it('only tightens: a stricter safe mode keeps its decision, with no team line when the floor added nothing', () => {
    const readOnly = setup({ environment: 'production', safeMode: 'readOnly' }, team({ write: 'confirm' }));
    expect(() => readOnly.gate.confirmationFor(input('UPDATE t SET a = 1 WHERE id = 1'))).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION', message: 'This connection is read-only' }),
    );
    const confirmAll = setup(
      { environment: 'production', safeMode: 'confirmAll' },
      team({ write: 'confirm' }),
    );
    const result = confirmAll.gate.confirmationFor(input('UPDATE t SET a = 1 WHERE id = 1'));
    expect(result).toMatchObject({ requireTypedName: false });
    expect(result?.teamFloor).toBeUndefined();
    const typed = setup(
      { environment: 'production', safeMode: 'confirmWrites' },
      team({ destructive: 'typed' }),
    );
    expect(typed.gate.confirmationFor(input('DROP TABLE t'))?.teamFloor).toBeUndefined();
  });

  it('leaves the app origin as it was: reads only, never a prompt', () => {
    const { gate } = setup({ environment: 'production', safeMode: 'off' }, team({ write: 'typed' }));
    expect(gate.confirmationFor(input('SELECT 1', 'app'))).toBeNull();
    expect(() => gate.confirmationFor(input('UPDATE t SET a = 1 WHERE id = 1', 'app'))).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION', message: 'This operation may only read' }),
    );
  });

  it('mcp (WP 5.18): team floors still tighten, and a confirmation becomes a rejection', () => {
    const write = 'UPDATE t SET a = 1 WHERE id = 1';
    const mcpInput = (sql: string, mcpWrites: boolean) => ({ ...input(sql, 'mcp'), mcpWrites });
    const { gate, floors } = setup({ environment: 'local', safeMode: 'off' });
    expect(gate.confirmationFor(mcpInput(write, true))).toBeNull();
    expect(gate.confirmationFor(mcpInput('SELECT 1', false))).toBeNull();
    floors.current = team({ write: 'confirm' });
    expect(() => gate.confirmationFor(mcpInput(write, true))).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION', data: { reason: 'needsConfirmation' } }),
    );
    floors.current = team({ write: 'block' });
    expect(() => gate.confirmationFor(mcpInput(write, true))).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION' }),
    );
    floors.current = null;
    expect(() => gate.confirmationFor({ ...mcpInput(write, true), atLeast: 'confirm' as const })).toThrow(
      expect.objectContaining({ code: 'READ_ONLY_VIOLATION', data: { reason: 'needsConfirmation' } }),
    );
  });

  it('mcp: check never returns a confirmation, and ignores a token', async () => {
    const { gate } = setup({ environment: 'local', safeMode: 'confirmWrites' });
    const write = { ...input('UPDATE t SET a = 1 WHERE id = 1', 'mcp'), mcpWrites: true };
    await expect(gate.check(write)).rejects.toMatchObject({ code: 'READ_ONLY_VIOLATION' });
    await expect(gate.check({ ...write, confirmationToken: 'anything' })).rejects.toMatchObject({
      code: 'READ_ONLY_VIOLATION',
    });
    await expect(gate.check(input('SELECT 1', 'mcp'))).resolves.toEqual({ allowed: true });
  });

  it('names the Project environment whose floor set the rung', () => {
    const BLOG = { projectName: 'blog', environmentKey: 'live' };
    const floors = (shop: SafetyFloor, blog: SafetyFloor): Floors => ({
      floor: mergeFloors([shop, blog]),
      from: [
        { ...SHOP, rungs: shop },
        { ...BLOG, rungs: blog },
      ],
    });
    const { gate, floors: current } = setup(
      { environment: 'local', safeMode: 'off' },
      floors({ write: 'confirm' }, { write: 'typed' }),
    );
    expect(gate.confirmationFor(input('UPDATE t SET a = 1 WHERE id = 1'))?.teamFloor).toEqual({
      ...BLOG,
      rung: 'typed',
    });
    current.current = floors({ write: 'confirm' }, { write: 'block' });
    expect(() => gate.confirmationFor(input('UPDATE t SET a = 1 WHERE id = 1'))).toThrow(
      expect.objectContaining({ hint: 'The project file of blog blocks this in live.' }),
    );
    current.current = floors({ destructive: 'typed' }, { write: 'confirm' });
    expect(gate.confirmationFor(input('DROP TABLE t'))?.teamFloor).toEqual({ ...SHOP, rung: 'typed' });
  });

  it('refuses a token issued before the floor changed', async () => {
    const { gate, floors } = setup({ environment: 'production', safeMode: 'confirmWrites' });
    const update = input('UPDATE t SET a = 1 WHERE id = 1');
    const before = await gate.check(update);
    if (!('token' in before)) throw new Error('expected a confirmation');
    floors.current = team({ write: 'typed' });
    await expect(gate.check({ ...update, confirmationToken: before.token })).rejects.toMatchObject({
      code: 'CONFIRMATION_INVALID',
    });
    const after = await gate.check(update);
    if (!('token' in after)) throw new Error('expected a confirmation');
    await expect(gate.check({ ...update, confirmationToken: after.token })).resolves.toEqual({
      allowed: true,
    });
  });
});

describe('team floors through the running core', () => {
  it('a connection linked to a Project environment with a floor asks for the typed name', async () => {
    const { client, store } = startWithConnection({
      config: { environment: 'production', safeMode: 'confirmWrites' },
    });
    const project = store.projects.insert({
      rootPath: '/nowhere/shop',
      data: {
        name: 'shop',
        color: null,
        environments: [{ key: 'production', name: 'Production', tag: 'production' }],
        detected: {
          laravel: false,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: {
          version: 1,
          environments: [{ key: 'production', name: 'Production', tag: 'production' }],
          safety: { production: { write: 'typed' } },
        },
      },
    });
    store.projectLinks.add({
      projectId: project.id,
      environmentKey: 'production',
      applet: 'database',
      kind: 'connection',
      targetId: 'conn-1',
    });
    await client.connections.open({ id: 'conn-1' });
    const result = await client.query.run({
      connectionId: 'conn-1',
      sessionKey: 'tab:t1',
      sql: 'UPDATE t SET a = 1 WHERE id = 1',
      sqlOffset: 0,
    });
    expect(result).toMatchObject({
      status: 'needsConfirmation',
      requireTypedName: true,
      teamFloor: { projectName: 'shop', environmentKey: 'production', rung: 'typed' },
    });
  });
});
