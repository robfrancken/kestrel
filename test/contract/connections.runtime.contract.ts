import type { PreConnectCommand } from '@suite/contracts';
import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';
import { sqliteConnection } from './_harness/live';

// connections.test/open/close/state (spec 02 §5.4). Owner: WP 1.6. Live cases run on a SQLite connection on both
// targets.

contract('connections.runtime', ({ test }) => {
  test('answers NOT_FOUND for a connection that does not exist', async ({ core }) => {
    await expect(core.connections.open({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.connections.state({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(core.connections.close({ id: 'no-such-connection' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('marks a call on a saved connection that is not open, so a window can reopen it', async ({
    core,
    target,
  }) => {
    const id = await sqliteConnection(core, target);
    await expect(core.schema.databases({ connectionId: id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'notOpen', connectionId: id },
    });
    await core.connections.open({ id });
    await core.connections.close({ id });
    await expect(core.schema.databases({ connectionId: id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
      data: { reason: 'notOpen', connectionId: id },
    });
  });

  test('opens a connection, broadcasting its states, and closes it', async ({ core, target }) => {
    const id = await sqliteConnection(core, target);
    expect(await core.connections.state({ id })).toEqual({ state: 'closed', error: null });
    const ready = new Promise<void>((resolve) =>
      core.on('connection.state', (e) => e.connectionId === id && e.state === 'ready' && resolve()),
    );
    const info = await core.connections.open({ id });
    await ready;
    expect(info).toMatchObject({ connectionId: id, engine: 'sqlite' });
    expect(await core.connections.state({ id })).toEqual({ state: 'ready', error: null });
    const closed = nextEvent(core, 'connection.state');
    await core.connections.close({ id });
    expect(await closed).toMatchObject({ connectionId: id, state: 'closed' });
  });

  test('keeps a connection open while another window holds it', async ({ core, openWindow, target }) => {
    const id = await sqliteConnection(core, target);
    const other = openWindow('other');
    await core.connections.open({ id });
    await other.connections.open({ id });
    await core.connections.close({ id });
    expect(await other.connections.state({ id })).toMatchObject({ state: 'ready' });
    await other.connections.close({ id });
    expect(await other.connections.state({ id })).toMatchObject({ state: 'closed' });
  });

  test('tests a draft and reports its steps', async ({ core, target }) => {
    const id = await sqliteConnection(core, target);
    const { connections } = await core.connections.list();
    const sqlite = connections.find((c) => c.id === id);
    if (!sqlite) throw new Error('The fixture needs a SQLite connection');
    const {
      id: _id,
      order: _order,
      storedSecrets: _s,
      createdAt: _c,
      updatedAt: _u,
      lastUsedAt: _l,
      ...draft
    } = sqlite;
    void [_id, _order, _s, _c, _u, _l];
    const result = await core.connections.test({ draft });
    expect(result.ok).toBe(true);
    expect(result.steps.map((s) => s.step)).toEqual(['tcp', 'tls', 'auth', 'ready']);
    expect(result.steps.find((s) => s.step === 'tls')?.status).toBe('skipped');
  });

  // The pre-connect and startup steps of Test connection (database 1.x §7.3). The mock never runs a program; the
  // core runs `process.execPath` after the stand-in main process approves it.
  const withSteps = async (
    core: Parameters<Parameters<typeof test>[1]>[0]['core'],
    target: 'mock' | 'core',
    extra: { preConnect?: PreConnectCommand; startupSql?: string },
  ) => {
    const id = await sqliteConnection(core, target);
    const { connections } = await core.connections.list();
    const sqlite = connections.find((c) => c.id === id);
    if (!sqlite) throw new Error('The fixture needs a SQLite connection');
    const {
      id: _id,
      order: _order,
      storedSecrets: _s,
      createdAt: _c,
      updatedAt: _u,
      lastUsedAt: _l,
      ...draft
    } = sqlite;
    void [_id, _order, _s, _c, _u, _l];
    return core.connections.test({ draft: { ...draft, ...extra } });
  };
  const command = (target: 'mock' | 'core', exitCode: number): PreConnectCommand => ({
    command: target === 'mock' ? (exitCode === 0 ? 'true' : 'fail') : process.execPath,
    args: target === 'mock' ? [] : ['-e', `process.exit(${exitCode})`],
    env: {},
    cwd: null,
    output: 'none',
    timeoutSeconds: 30,
  });

  test('reports the pre-connect and startup steps of a draft that has them', async ({ core, target }) => {
    const result = await withSteps(core, target, {
      preConnect: command(target, 0),
      startupSql: 'PRAGMA foreign_keys = ON',
    });
    expect(result.ok).toBe(true);
    const steps = result.steps.map((s) => s.step);
    expect(steps[0]).toBe('preConnect');
    expect(result.steps[0]?.status).toBe('ok');
    expect(steps.indexOf('startup')).toBeGreaterThan(steps.indexOf('auth'));
    expect(steps.indexOf('startup')).toBeLessThan(steps.indexOf('ready'));
    expect(result.steps.find((s) => s.step === 'startup')?.status).toBe('ok');
  });

  // WP 5.6 (review of #456): the Postgres driver refuses plain text to a remote Redshift before any socket opens.
  test('refuses an Amazon Redshift connection without TLS to another computer, on open and on test', async ({
    core,
  }) => {
    const draft = {
      name: 'warehouse',
      engine: 'redshift' as const,
      groupId: null,
      color: null,
      environment: 'development' as const,
      safeMode: 'off' as const,
      host: 'warehouse.example.test',
      port: 5439,
      socketPath: null,
      database: 'dev',
      user: 'suite',
      file: null,
      ssl: { mode: 'disable' as const, caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options: {},
      secretPolicy: {},
      secrets: { dbPassword: 'pw' },
    };
    const refusal = {
      code: 'INVALID_INPUT',
      message: 'Amazon Redshift connections without TLS go only to a server on this computer.',
    };
    const saved = await core.connections.save({ draft });
    await expect(core.connections.open({ id: saved.id })).rejects.toMatchObject(refusal);
    const result = await core.connections.test({ draft });
    expect(result).toMatchObject({ ok: false, serverVersion: null });
    expect(result.steps.map((s) => `${s.step}:${s.status}`)).toEqual([
      'tcp:ok',
      'tls:skipped',
      'auth:ok',
      'ready:error',
    ]);
    expect(result.steps.at(-1)?.error).toMatchObject(refusal);
  });

  // fix/test-secret-endpoint: a saved connection's own password, stored or asked for, goes only to the endpoint it
  // was saved for. The prompt comes before the network, so both targets show it for a server that isn't there.
  test("asks for a saved connection's password only while the tested draft keeps its endpoint", async ({
    core,
  }) => {
    const draft = {
      name: 'asks',
      engine: 'postgres' as const,
      groupId: null,
      color: null,
      environment: 'development' as const,
      safeMode: 'default' as const,
      host: '127.0.0.1',
      port: 9,
      socketPath: null,
      database: 'postgres',
      user: 'nobody',
      file: null,
      ssl: { mode: 'disable' as const, caFile: null, certFile: null, keyFile: null },
      ssh: null,
      options: {},
      secretPolicy: { dbPassword: 'ask' as const },
    };
    const { id } = await core.connections.save({ draft });
    const asked: string[] = [];
    core.on('prompt.request', (prompt) => {
      asked.push(prompt.kind === 'secret' ? prompt.secret : prompt.kind);
      void core.prompts.respond({
        promptId: prompt.promptId,
        response: { kind: 'secret', value: null, remember: false },
      });
    });
    expect((await core.connections.test({ draft: { ...draft, id } })).ok).toBe(false);
    expect(asked).toEqual(['dbPassword']);
    for (const moved of [{ port: 10 }, { ssl: { ...draft.ssl, mode: 'require' as const } }])
      expect((await core.connections.test({ draft: { ...draft, id, ...moved } })).ok).toBe(false);
    expect(asked).toEqual(['dbPassword']);
  });

  // 2.49.0 (02 §5.az): a refused connection names the host and port it was going to, and never the password; a draft
  // without a port names the engine's default (review of #561).
  const unreachable = (port: number | null) => ({
    name: 'unreachable',
    engine: 'postgres' as const,
    groupId: null,
    color: null,
    environment: 'development' as const,
    safeMode: 'default' as const,
    host: 'refused.invalid',
    port,
    socketPath: null,
    database: 'postgres',
    user: 'nobody',
    file: null,
    ssl: { mode: 'disable' as const, caFile: null, certFile: null, keyFile: null },
    ssh: null,
    options: {},
    secretPolicy: {},
    secrets: { dbPassword: 'pw-contract-7' },
  });

  for (const [port, named] of [
    [6543, 6543],
    [null, 5432],
  ] as const)
    test(`names the host and port of a server it cannot reach (port ${String(port)})`, async ({ core }) => {
      const result = await core.connections.test({ draft: unreachable(port) });
      expect(result.ok).toBe(false);
      expect(result.steps.find((s) => s.step === 'tcp')).toMatchObject({
        status: 'error',
        error: { code: 'CONNECTION_REFUSED', data: { host: 'refused.invalid', port: named } },
      });
      expect(JSON.stringify(result)).not.toContain('pw-contract-7');
    });

  test('stops at a failing pre-connect command and skips the rest', async ({ core, target }) => {
    const result = await withSteps(core, target, { preConnect: command(target, 1) });
    expect(result.ok).toBe(false);
    expect(result.steps[0]).toMatchObject({
      step: 'preConnect',
      status: 'error',
      error: { code: 'TOOL_FAILED', data: { phase: 'preConnect' } },
    });
    for (const step of result.steps.slice(1)) expect(step.status).toBe('skipped');
  });
  test(
    'tests a kubernetes tunnel step by step (WP 4.1 for 5.19)',
    async ({ core }) => {
      const result = await core.connections.test({
        draft: {
          name: 'Cluster',
          engine: 'postgres',
          groupId: null,
          color: null,
          environment: 'staging',
          safeMode: 'default',
          host: 'localhost',
          port: 5432,
          socketPath: null,
          database: 'app',
          user: 'app',
          file: null,
          ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null }, // sign-in needs TLS (2.45.0)
          ssh: null,
          options: {},
          secretPolicy: {},
          secrets: { dbPassword: 'pw' },
          tunnel: {
            kind: 'kubernetes',
            kubeconfig: null,
            context: 'staging',
            namespace: 'data',
            resource: { kind: 'service', name: 'postgres' },
            remotePort: 5432,
          },
          auth: { kind: 'awsRdsIam', accessKeyId: null, profile: null, region: 'eu-west-1' },
        },
      });
      expect(result.steps.map((s) => `${s.step}:${s.status}`)).toEqual([
        'tunnel:ok',
        'tcp:ok',
        'tls:ok',
        'token:ok',
        'auth:ok',
        'ready:ok',
      ]);
      expect(result.steps[0]?.message).toContain('service/postgres in data');
    },
    { mockOnly: '5.19' },
  );
});
