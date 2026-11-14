import {
  SuiteErrorException,
  type ConnectionConfig,
  type ConnectionDraft,
  type EngineId,
  type SuiteError,
} from '@suite/contracts';
import { createFakeDriver, type DriverDescriptor } from '@suite/driver-api';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import type { SqlDialect } from '@suite/sql-tools';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPromptManager } from '#core/runtime/prompts';
import { createSecretBroker } from '#core/runtime/secrets';
import { createCloudTunnels } from '#core/tunnels/cloud-tunnels';
import { createConnectionTester } from '#core/runtime/test-connection';
import { createDriverRegistry } from '#core/server/drivers';
import { createMemoryStore } from '#core/store/memory';
import {
  connectionConfig,
  fakeMain,
  fakeSsh,
  recordingEvents,
  recordingLogger,
  savedGrants,
  windowA,
} from './fakes';
import {
  buildDeps,
  fakeCommand,
  preConnectCommand,
  printing,
  PROGRAM,
  type Respond,
} from './pre-connect/fakes';

const PASSWORD = 'draft-secret-71';
const hop = (host: string) => ({
  alias: null,
  host,
  port: 22,
  user: 'me',
  auth: 'agent' as const,
  keyFile: null,
});

function draftOf(overrides: Partial<ConnectionDraft> = {}): ConnectionDraft {
  const rest: Partial<ConnectionConfig> = connectionConfig();
  for (const key of ['id', 'order', 'createdAt', 'updatedAt', 'lastUsedAt'] as const) delete rest[key];
  return { ...(rest as ConnectionDraft), secrets: { dbPassword: PASSWORD }, ...overrides };
}

interface SetupOptions {
  failWith?: SuiteError;
  tunnelFail?: SuiteError;
  /** The password the server accepts; PASSWORD by default. */
  serverPassword?: string;
  /** The driver's SQL dialect; postgres by default. */
  dialect?: SqlDialect;
  /** The engine id the driver registers under (and the drafts use); the fake's by default. */
  engine?: EngineId;
  /** Fails the session's read-only statement, which the fake doesn't know. */
  readOnlyFails?: SuiteError;
  /** What the pre-connect command's runs do (the draft needs `preConnect`). */
  command?: Respond;
  /** Whether the user approves the command in main's dialog; yes by default. */
  confirm?: boolean;
}

function setup(options: SetupOptions = {}) {
  const fake = createFakeDriver({
    password: options.serverPassword ?? PASSWORD,
    ...(options.engine ? { engine: options.engine } : {}),
  });
  if (options.failWith) fake.server.failures.connect = options.failWith;
  /** Who each connect signed in as, and every statement the test sessions were sent. */
  const signIns: { user: string | null; password: string | null }[] = [];
  const sent: string[] = [];
  /** Whether each connect asked the driver for a read-only session. */
  const readOnlyConnects: boolean[] = [];
  const descriptor: DriverDescriptor = {
    ...fake.descriptor,
    createDialect: (server) => ({
      ...fake.descriptor.createDialect(server),
      sqlToolsDialect: options.dialect ?? 'postgres',
    }),
    async connect(params, signal) {
      signIns.push({ user: params.user, password: params.password });
      readOnlyConnects.push(params.readOnly);
      const driver = await fake.descriptor.connect(params, signal);
      const execute = driver.execute.bind(driver);
      driver.execute = (sql, opts) => {
        sent.push(sql);
        // The fake doesn't know the read-only statement: it succeeds, or fails as asked.
        if (/^SET SESSION /i.test(sql))
          return options.readOnlyFails
            ? Promise.reject(new SuiteErrorException(options.readOnlyFails))
            : Promise.resolve({
                returnedRows: false,
                rowsAffected: null,
                command: 'SET',
                lastInsertId: null,
              });
        return execute(sql, opts);
      };
      return driver;
    },
  };
  const store = createMemoryStore();
  for (const host of ['jump', 'inner'])
    store.knownHosts.add({
      host,
      port: 22,
      keyType: 'ssh-ed25519',
      fingerprintSha256: `SHA256:KEY${host === 'jump' ? 0 : 1}`,
    });
  const events = recordingEvents();
  const logger = recordingLogger();
  const prompts = createPromptManager({ events });
  const drivers = createDriverRegistry([descriptor]);
  const { main, confirmations } = fakeMain({ confirmCommand: options.confirm ?? true });
  const secrets = createSecretBroker({ store, main, prompts, logger, drivers });
  const ssh = fakeSsh({ failWith: options.tunnelFail ?? null });
  const command = fakeCommand(options.command);
  const egress = createEgressGate({ sink: memoryLedgerSink() });
  const tester = createConnectionTester({
    store,
    secrets,
    drivers,
    prompts,
    ssh,
    egress,
    applicationName: 'App',
    main,
    events,
    savedGrants: savedGrants(store),
    cloudTunnels: createCloudTunnels({ store, main, logger }),
    logger,
    preConnect: { spawn: command.spawn, kill: command.kill, build: buildDeps() },
  });
  return {
    fake,
    store,
    ssh,
    tester,
    signIns,
    sent,
    readOnlyConnects,
    events,
    command,
    confirmations,
    egress,
  };
}

const shape = (steps: { step: string; status: string; hop?: number }[]) =>
  steps.map((s) => `${s.step}${s.hop === undefined ? '' : s.hop}:${s.status}`);

describe('connections.test, review of #522', () => {
  afterEach(() => vi.restoreAllMocks());

  it('allows Entra’s host beside the first SSH hop for a client secret (item 4)', async () => {
    const { tester, egress } = setup();
    const allow = vi.spyOn(egress, 'allow');
    vi.spyOn(egress, 'fetch').mockRejectedValue(new Error('no network in tests'));
    const entra = {
      kind: 'azureEntra' as const,
      tenantId: '11111111-2222-3333-4444-555555555555',
      clientId: '99999999-8888-7777-6666-555555555555',
      method: 'clientSecret' as const,
    };
    await tester.test(
      draftOf({
        ssh: { hops: [hop('jump')] },
        ssl: { mode: 'verify-full', caFile: null, certFile: null, keyFile: null },
        auth: entra,
        secrets: { cloudSecret: 'entra-secret' },
      }),
      windowA,
    );
    expect(allow.mock.calls.map(([rule]) => `${rule.host}:${rule.port}:${rule.protocol}`)).toEqual(
      expect.arrayContaining(['login.microsoftonline.com:443:https']),
    );
  });

  it('gives the driver a fetch that follows no redirect (item 1, #518)', async () => {
    const { tester, fake, egress } = setup();
    const connect = vi.spyOn(fake.descriptor, 'connect');
    const fetch = vi.spyOn(egress, 'fetch').mockResolvedValue(new Response(''));
    await tester.test(draftOf(), windowA);
    await connect.mock.calls[0]?.[0].fetch?.('http://127.0.0.1:1/', {});
    expect(fetch.mock.calls[0]?.[3]).toEqual({ redirect: 'error' });
  });
});

describe('connections.test', () => {
  it('reports every step on success, with the server version, and cleans up', async () => {
    const { tester, fake, store } = setup();
    const result = await tester.test(draftOf(), windowA);
    expect(result).toMatchObject({ ok: true, serverVersion: 'Fake 1.0' });
    expect(shape(result.steps)).toEqual(['tcp:ok', 'tls:skipped', 'auth:ok', 'ready:ok']);
    expect(fake.server.openSessions()).toBe(0);
    expect(store.secrets.keys('conn-1')).toEqual([]);
  });

  it('reports hops with their durations, and tls when SSL is on', async () => {
    const { tester, ssh } = setup();
    const result = await tester.test(
      draftOf({
        ssh: { hops: [hop('jump'), hop('inner')] },
        ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null },
      }),
      windowA,
    );
    expect(shape(result.steps)).toEqual([
      'sshHop0:ok',
      'sshHop1:ok',
      'tcp:ok',
      'tls:ok',
      'auth:ok',
      'ready:ok',
    ]);
    expect(result.steps[0]?.durationMs).toBe(5);
    expect(ssh.tunnels[0]?.closed).toBe(true);
  });

  // 2.55.0: through a saved Server, its route and its own secrets; a draft's sshPassword never goes there.
  it("goes through a saved Server's route, with the Server's secrets", async () => {
    const { tester, ssh, store } = setup();
    const { id } = store.servers.insert({
      name: 'inner',
      host: 'inner',
      port: 22,
      user: 'deploy',
      auth: 'password',
      keyPath: null,
      jumpHosts: [hop('jump')],
      environment: 'production',
      color: null,
      secretPolicy: 'store',
    });
    store.serverSecrets.set(id, 'password', { ciphertext: 'enc:server-pw', backend: 'keychain' });
    const result = await tester.test(
      draftOf({ sshServerId: id, secrets: { dbPassword: PASSWORD, 'sshPassword:1': 'draft-pw' } }),
      windowA,
    );
    expect(shape(result.steps)).toEqual([
      'sshHop0:ok',
      'sshHop1:ok',
      'tcp:ok',
      'tls:skipped',
      'auth:ok',
      'ready:ok',
    ]);
    const [tunnel] = ssh.tunnels;
    expect(tunnel?.options.hops).toMatchObject([{ host: 'jump' }, { host: 'inner', user: 'deploy' }]);
    await expect(tunnel?.options.getSecret(1, 'password')).resolves.toBe('server-pw');
  });

  it('refuses a draft whose Server is gone, before anything connects', async () => {
    const { tester, ssh, signIns } = setup();
    await expect(tester.test(draftOf({ sshServerId: 'gone' }), windowA)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(ssh.tunnels).toEqual([]);
    expect(signIns).toEqual([]);
  });

  it.each([
    ['CONNECTION_REFUSED', ['tcp:error', 'tls:skipped', 'auth:skipped', 'ready:skipped']],
    ['CONNECTION_TIMEOUT', ['tcp:error', 'tls:skipped', 'auth:skipped', 'ready:skipped']],
    ['TLS_ERROR', ['tcp:ok', 'tls:error', 'auth:skipped', 'ready:skipped']],
    ['AUTH_FAILED', ['tcp:ok', 'tls:ok', 'auth:error', 'ready:skipped']],
    ['DATABASE_NOT_FOUND', ['tcp:ok', 'tls:ok', 'auth:ok', 'ready:error']],
  ] as const)('maps %s to its step and skips the rest', async (code, expected) => {
    const failure = { code, message: 'nope', retryable: false };
    const { tester } = setup({ failWith: failure });
    const result = await tester.test(
      draftOf({ ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null } }),
      windowA,
    );
    expect(result.ok).toBe(false);
    expect(shape(result.steps)).toEqual(expected);
    expect(result.steps.find((s) => s.status === 'error')).toMatchObject({
      error: { code },
      message: 'nope',
    });
  });

  // 02 §5.az: the draft's own host and port, not the tunnel's local end; a TLS error names neither.
  it.each([
    ['CONNECTION_REFUSED', { host: 'db.internal', port: 5432 }],
    ['CONNECTION_TIMEOUT', { host: 'db.internal', port: 5432 }],
    ['TLS_ERROR', undefined],
  ] as const)('names where %s was going', async (code, data) => {
    const { tester } = setup({ failWith: { code, message: 'nope', retryable: false } });
    const result = await tester.test(draftOf(), windowA);
    expect(result.steps.find((s) => s.status === 'error')?.error?.data).toEqual(data);
  });

  it('names no host and port for a refused socket (review of #561)', async () => {
    const { tester } = setup({ failWith: { code: 'CONNECTION_REFUSED', message: 'nope', retryable: false } });
    const result = await tester.test(draftOf({ socketPath: '/tmp/.s.PGSQL.5432' }), windowA);
    expect(result.steps.find((s) => s.status === 'error')?.error).not.toHaveProperty('data.host');
  });

  it('maps an SSH failure to its hop, skips the rest and closes nothing left open', async () => {
    const tunnelFail = {
      code: 'SSH_TUNNEL_FAILED' as const,
      message: 'forward refused',
      retryable: false,
      data: { hop: 1 },
    };
    const { tester, fake } = setup({ tunnelFail });
    const result = await tester.test(draftOf({ ssh: { hops: [hop('jump'), hop('inner')] } }), windowA);
    expect(shape(result.steps)).toEqual([
      'sshHop0:ok',
      'sshHop1:error',
      'tcp:skipped',
      'tls:skipped',
      'auth:skipped',
      'ready:skipped',
    ]);
    expect(fake.server.openSessions()).toBe(0);
  });

  it('uses the stored password of a saved connection when the draft has none', async () => {
    const { tester, store } = setup();
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    const result = await tester.test(draftOf({ id: 'conn-1', secrets: {} }), windowA);
    expect(result.ok).toBe(true);
  });

  // fix/test-secret-endpoint: testing an edited draft never sends the saved password to a new endpoint.
  it.each([
    ['host', { host: 'elsewhere.example' }],
    ['port', { port: 6543 }],
    ['TLS mode', { ssl: { mode: 'require', caFile: null, certFile: null, keyFile: null } }],
  ] as const)('sends no stored password once the draft changes the %s', async (_what, changed) => {
    const { tester, store, signIns } = setup();
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: `enc:${PASSWORD}`, backend: 'keychain' });
    const result = await tester.test(draftOf({ id: 'conn-1', secrets: {}, ...changed }), windowA);
    expect(result.ok).toBe(false);
    expect(signIns.map((s) => s.password)).toEqual([null]);
  });

  it('uses the password typed in a draft that changes the host', async () => {
    const { tester, store, signIns } = setup();
    store.connections.save(connectionConfig());
    store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:the-old-one', backend: 'keychain' });
    const result = await tester.test(draftOf({ id: 'conn-1', host: 'elsewhere.example' }), windowA);
    expect(result.ok).toBe(true);
    expect(signIns.map((s) => s.password)).toEqual([PASSWORD]);
  });

  it('asks for no saved password once the draft changes the host, and asks while it keeps it', async () => {
    const { tester, store, events } = setup();
    store.connections.save(connectionConfig({ secretPolicy: { dbPassword: 'ask' } }));
    const moved = await tester.test(
      draftOf({ id: 'conn-1', secrets: {}, host: 'elsewhere.example' }),
      windowA,
    );
    expect(moved.ok).toBe(false);
    expect(events.of('prompt.request')).toEqual([]);
    const controller = new AbortController();
    const kept = tester.test(draftOf({ id: 'conn-1', secrets: {} }), windowA, controller.signal);
    await expect.poll(() => events.of('prompt.request').length).toBe(1);
    controller.abort();
    await kept.catch(() => undefined);
  });
});

const TOKEN = 'token-from-command-5c1e';
const STARTUP = "SET TIME ZONE 'UTC'; SELECT 1 AS a";
/** A command that fails with exit code 3, after printing `stdout` and `stderr`. */
const failing =
  (stdout = '', stderr = 'no session'): Respond =>
  (child) =>
    setImmediate(() => child.finish(3, stdout, stderr));

describe('connections.test: steps for unused features', () => {
  it('reports no preConnect or startup step for a draft without a command or startup SQL', async () => {
    const { tester } = setup();
    const result = await tester.test(draftOf({ preConnect: null, startupSql: '  \n\t ' }), windowA);
    expect(shape(result.steps)).toEqual(['tcp:ok', 'tls:skipped', 'auth:ok', 'ready:ok']);
  });
});

describe('connections.test: the pre-connect command (CONN-12)', () => {
  it('runs it first, before SSH, after the confirmation, and signs in with its password', async () => {
    const env = setup({ serverPassword: TOKEN, command: printing(`${TOKEN}\n`) });
    const result = await env.tester.test(
      draftOf({ preConnect: preConnectCommand(), ssh: { hops: [hop('jump')] } }),
      windowA,
    );
    expect(result.ok).toBe(true);
    expect(shape(result.steps)).toEqual([
      'preConnect:ok',
      'sshHop0:ok',
      'tcp:ok',
      'tls:skipped',
      'auth:ok',
      'ready:ok',
    ]);
    // The resolved path only: never its arguments, variables or output.
    expect(result.steps[0]).toEqual({
      step: 'preConnect',
      status: 'ok',
      durationMs: expect.any(Number) as number,
      message: PROGRAM,
    });
    expect(env.signIns).toEqual([{ user: 'alice', password: TOKEN }]);
    expect(env.command.spawn).toHaveBeenCalledWith(
      PROGRAM,
      ['--host', 'db.internal', '--user', 'alice'],
      expect.anything(),
    );
    // The configured destination, never the tunnel's local end.
    expect(env.confirmations).toMatchObject([
      {
        windowId: 'a',
        connectionName: 'Fake',
        destination: 'alice@db.internal:5432/postgres',
        program: PROGRAM,
      },
    ]);
  });

  it('signs in as the user, with the password, of a credentials output', async () => {
    const output = JSON.stringify({ data: { username: 'v-token-user', password: TOKEN } });
    const env = setup({ serverPassword: TOKEN, command: printing(output) });
    const result = await env.tester.test(
      draftOf({ preConnect: preConnectCommand({ output: 'credentials' }) }),
      windowA,
    );
    expect(result.ok).toBe(true);
    expect(env.signIns).toEqual([{ user: 'v-token-user', password: TOKEN }]);
  });

  it("keeps the draft's password when the command's output is none", async () => {
    const env = setup({ command: printing('not a password\n') });
    const result = await env.tester.test(
      draftOf({ preConnect: preConnectCommand({ output: 'none' }) }),
      windowA,
    );
    expect(shape(result.steps)).toEqual(['preConnect:ok', 'tcp:ok', 'tls:skipped', 'auth:ok', 'ready:ok']);
    expect(env.signIns).toEqual([{ user: 'alice', password: PASSWORD }]);
  });

  it("fails the step with the command's error and skips every later one, hops and startup included", async () => {
    const env = setup({ command: failing() });
    const result = await env.tester.test(
      draftOf({
        preConnect: preConnectCommand(),
        startupSql: STARTUP,
        ssh: { hops: [hop('jump'), hop('inner')] },
      }),
      windowA,
    );
    expect(result).toMatchObject({ ok: false, serverVersion: null });
    expect(shape(result.steps)).toEqual([
      'preConnect:error',
      'sshHop0:skipped',
      'sshHop1:skipped',
      'tcp:skipped',
      'tls:skipped',
      'auth:skipped',
      'startup:skipped',
      'ready:skipped',
    ]);
    expect(result.steps[0]).toMatchObject({
      message: 'token failed (exit code 3)',
      error: { code: 'TOOL_FAILED', data: { phase: 'preConnect', exitCode: 3 } },
    });
    expect(env.ssh.tunnels).toEqual([]);
    expect(env.signIns).toEqual([]);
  });

  it('reports a declined confirmation as PROMPT_CANCELLED, and spawns nothing', async () => {
    const env = setup({ confirm: false });
    const result = await env.tester.test(draftOf({ preConnect: preConnectCommand() }), windowA);
    expect(shape(result.steps)).toEqual([
      'preConnect:error',
      'tcp:skipped',
      'tls:skipped',
      'auth:skipped',
      'ready:skipped',
    ]);
    expect(result.steps[0]?.error).toMatchObject({ code: 'PROMPT_CANCELLED', data: { phase: 'preConnect' } });
    expect(env.command.spawn).not.toHaveBeenCalled();
    expect(env.signIns).toEqual([]);
  });
});

describe('connections.test: startup SQL (CONN-11)', () => {
  it.each([
    [STARTUP, '2 statements', ["SET TIME ZONE 'UTC'", 'SELECT 1 AS a']],
    ['SELECT 1 AS a;', '1 statement', ['SELECT 1 AS a']],
  ])('runs %j on the test session after auth: %s', async (startupSql, message, statements) => {
    const env = setup();
    const result = await env.tester.test(draftOf({ startupSql }), windowA);
    expect(result.ok).toBe(true);
    expect(shape(result.steps)).toEqual(['tcp:ok', 'tls:skipped', 'auth:ok', 'startup:ok', 'ready:ok']);
    expect(result.steps[3]).toMatchObject({ message });
    expect(env.sent).toEqual(statements);
    expect(env.fake.server.openSessions()).toBe(0);
  });

  it('re-applies read-only after each startup statement of a readOnly draft, in order', async () => {
    const env = setup({ engine: 'postgres' });
    const result = await env.tester.test(
      draftOf({ engine: 'postgres', startupSql: STARTUP, safeMode: 'readOnly' }),
      windowA,
    );
    expect(result.ok).toBe(true);
    const readOnly = 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY';
    expect(env.sent).toEqual(["SET TIME ZONE 'UTC'", readOnly, 'SELECT 1 AS a', readOnly]);
  });

  it('fails the startup step when the read-only re-apply fails, skipping ready', async () => {
    const env = setup({
      engine: 'postgres',
      readOnlyFails: { code: 'QUERY_ERROR', message: 'cannot set', retryable: false },
    });
    const result = await env.tester.test(
      draftOf({ engine: 'postgres', startupSql: STARTUP, safeMode: 'readOnly' }),
      windowA,
    );
    expect(result.ok).toBe(false);
    expect(shape(result.steps).slice(-2)).toEqual(['startup:error', 'ready:skipped']);
  });

  // Security review L1: the draft comes from the renderer, so it can't lower a saved connection's level.
  it('keeps a saved readOnly connection read-only when its draft says off, re-applying after each statement', async () => {
    const env = setup({ engine: 'postgres' });
    env.store.connections.save(connectionConfig({ engine: 'postgres', safeMode: 'readOnly' }));
    const result = await env.tester.test(
      draftOf({ id: 'conn-1', engine: 'postgres', startupSql: STARTUP, safeMode: 'off' }),
      windowA,
    );
    expect(result.ok).toBe(true);
    expect(env.readOnlyConnects).toEqual([true]);
    const readOnly = 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY';
    expect(env.sent).toEqual(["SET TIME ZONE 'UTC'", readOnly, 'SELECT 1 AS a', readOnly]);
  });

  it("keeps a saved connection read-only by its environment's default level too", async () => {
    const env = setup({ engine: 'postgres' });
    env.store.connections.save(connectionConfig({ engine: 'postgres', environment: 'production' }));
    env.store.settings.set('safety.defaultLevels', {
      ...env.store.settings.get()['safety.defaultLevels'],
      production: 'readOnly',
    });
    await env.tester.test(
      draftOf({ id: 'conn-1', engine: 'postgres', startupSql: STARTUP, environment: 'development' }),
      windowA,
    );
    expect(env.readOnlyConnects).toEqual([true]);
  });

  it("logs a saved connection's startup statements and read-only re-applies to its console, as session test", async () => {
    const env = setup({ engine: 'postgres' });
    env.store.connections.save(connectionConfig({ engine: 'postgres', safeMode: 'readOnly' }));
    await env.tester.test(draftOf({ id: 'conn-1', engine: 'postgres', startupSql: STARTUP }), windowA);
    const readOnly = 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY';
    const entries = env.events.of('console.entry');
    expect(entries.every((entry) => entry.to === 'all')).toBe(true);
    expect(entries.map((entry) => entry.payload)).toMatchObject([
      {
        connectionId: 'conn-1',
        sessionKey: 'test',
        origin: 'startup',
        sql: "SET TIME ZONE 'UTC'",
        status: 'ok',
      },
      { connectionId: 'conn-1', sessionKey: 'test', origin: 'app', sql: readOnly, status: 'ok' },
      { connectionId: 'conn-1', sessionKey: 'test', origin: 'startup', sql: 'SELECT 1 AS a', status: 'ok' },
      { connectionId: 'conn-1', sessionKey: 'test', origin: 'app', sql: readOnly, status: 'ok' },
    ]);
  });

  it('logs nothing for an unsaved draft, or one whose connection is gone: there is no console to log to', async () => {
    const env = setup();
    await env.tester.test(draftOf({ startupSql: STARTUP }), windowA);
    await env.tester.test(draftOf({ id: 'deleted', startupSql: STARTUP }), windowA);
    expect(env.sent).toEqual([
      "SET TIME ZONE 'UTC'",
      'SELECT 1 AS a',
      "SET TIME ZONE 'UTC'",
      'SELECT 1 AS a',
    ]);
    expect(env.events.of('console.entry')).toEqual([]);
  });

  it('sends no read-only statements for a draft that is not readOnly', async () => {
    const env = setup({ engine: 'postgres' });
    await env.tester.test(draftOf({ engine: 'postgres', startupSql: STARTUP, safeMode: 'off' }), windowA);
    expect(env.sent).toEqual(["SET TIME ZONE 'UTC'", 'SELECT 1 AS a']);
  });

  it.each([
    [
      'postgres',
      "SET TIME ZONE 'UTC'; SELECT 1 AS a; INSERT INTO t VALUES (1)",
      'Startup SQL, statement 3: Startup SQL may only change session settings or read',
    ],
    [
      'mysql',
      "SET SESSION sql_mode = 'ANSI'; SET GLOBAL max_connections = 10",
      "Startup SQL, statement 2: Startup SQL may change this session's settings only, not the server's",
    ],
    [
      'mariadb',
      'SET NAMES utf8mb4; /*M!999999 SELECT 1 */ SET STATEMENT max_statement_time=1 FOR DELETE FROM t',
      "Startup SQL, statement 2: Startup SQL can't contain executable comments (/*! … */ or /*M! … */)",
    ],
    [
      'mysql',
      "SET NAMES utf8mb4; SET @x = '\\', GLOBAL max_connections = 1 -- '",
      "Startup SQL, statement 2: Startup SQL can't contain a backslash on this engine: the server's settings decide whether it escapes a quote",
    ],
  ] as const)(
    'refuses a %s statement the startup rule rejects, running none',
    async (dialect, startupSql, message) => {
      const env = setup({ dialect });
      const result = await env.tester.test(draftOf({ startupSql }), windowA);
      expect(result.ok).toBe(false);
      expect(shape(result.steps)).toEqual([
        'tcp:ok',
        'tls:skipped',
        'auth:ok',
        'startup:error',
        'ready:skipped',
      ]);
      expect(result.steps[3]).toMatchObject({ message, error: { code: 'READ_ONLY_VIOLATION', message } });
      expect(env.sent).toEqual([]);
      expect(env.fake.server.openSessions()).toBe(0);
    },
  );

  it("names the failing statement, with the database's message, and skips ready", async () => {
    const env = setup();
    env.fake.server.failures.execute = (sql) =>
      sql === 'SELECT 1 AS a'
        ? { code: 'QUERY_ERROR', message: 'permission denied for function a', retryable: false }
        : null;
    const result = await env.tester.test(draftOf({ startupSql: STARTUP }), windowA);
    const message = 'Startup SQL, statement 2: permission denied for function a';
    expect(result).toMatchObject({ ok: false, serverVersion: null });
    expect(shape(result.steps)).toEqual([
      'tcp:ok',
      'tls:skipped',
      'auth:ok',
      'startup:error',
      'ready:skipped',
    ]);
    expect(result.steps[3]).toMatchObject({ message, error: { code: 'QUERY_ERROR', message } });
    expect(env.sent).toEqual(["SET TIME ZONE 'UTC'", 'SELECT 1 AS a']);
    expect(env.fake.server.openSessions()).toBe(0);
  });

  it.each([
    ['AUTH_FAILED', ['tcp:ok', 'tls:skipped', 'auth:error', 'startup:skipped', 'ready:skipped']],
    ['DATABASE_NOT_FOUND', ['tcp:ok', 'tls:skipped', 'auth:ok', 'startup:skipped', 'ready:error']],
  ] as const)('skips the startup step when the connect fails with %s', async (code, expected) => {
    const { tester } = setup({ failWith: { code, message: 'nope', retryable: false } });
    const result = await tester.test(draftOf({ startupSql: STARTUP }), windowA);
    expect(shape(result.steps)).toEqual(expected);
  });

  it('runs both: the command first, the startup SQL after auth', async () => {
    const env = setup({ serverPassword: TOKEN, command: printing(`${TOKEN}\n`) });
    const result = await env.tester.test(
      draftOf({ preConnect: preConnectCommand(), startupSql: STARTUP }),
      windowA,
    );
    expect(shape(result.steps)).toEqual([
      'preConnect:ok',
      'tcp:ok',
      'tls:skipped',
      'auth:ok',
      'startup:ok',
      'ready:ok',
    ]);
  });
});

describe("connections.test: the command's output stays in the core (§7.4 row 9)", () => {
  const CANARY = 'canary-3b7e19d5';
  const credentials = JSON.stringify({ user: `u-${CANARY}`, password: CANARY });
  it.each([
    ['signs in with it', { serverPassword: CANARY, command: printing(credentials) }, 'ready'],
    ['is refused by the server, which names the user', { command: printing(credentials) }, 'auth'],
    [
      'fails, repeating it in its error output',
      { command: failing(credentials, `bad ${CANARY}`) },
      'preConnect',
    ],
  ] as const)('never reports it when the command %s', async (_, options, last) => {
    const env = setup(options);
    const result = await env.tester.test(
      draftOf({ preConnect: preConnectCommand({ output: 'credentials' }), startupSql: STARTUP }),
      windowA,
    );
    expect(result.steps.filter((s) => s.status !== 'skipped').at(-1)?.step).toBe(last);
    expect(JSON.stringify(result)).not.toContain(CANARY);
  });
});
