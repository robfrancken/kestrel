import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  isSuiteError,
  type ConnectionConfig,
  type PreConnectCommand,
  type SuiteError,
} from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { createEgressGate, memoryLedgerSink } from '@suite/egress';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createConnectionManager } from '#core/runtime/connection-manager';
import { runtimeInternals } from '#core/runtime/internals';
import { createPromptManager } from '#core/runtime/prompts';
import { createSafetyGate } from '#core/runtime/safety';
import { createSecretBroker } from '#core/runtime/secrets';
import { createDriverRegistry } from '#core/server/drivers';
import type { Logger } from '#core/services';
import { createSqliteStore } from '#core/store/sqlite';
import { connectionConfig, fakeMain, fakeSsh, recordingEvents, savedGrants, windowA } from '../fakes';
import { buildDeps, fakeCommand, preConnectCommand, printing, type Respond } from './fakes';

// Database 1.x §7.4 row 9: a pre-connect command's output goes only into that connection's sealed credentials. A
// canary it prints, or repeats in its error output, never reaches a log line (any level), an event (connection.state
// errors included), the runtime's debug state, an error's message, detail or hint, or the app store's file.

const CANARY = 'canary-3b7e19d5';
const run = () => ({
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
  batchSize: 10,
  origin: 'editor' as const,
  signal: new AbortController().signal,
});

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A logger that spies on every level. */
function spyLogger() {
  const logger = { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } satisfies Logger;
  const calls = () => JSON.stringify(Object.values(logger).map((level) => level.mock.calls));
  return { logger, calls };
}

interface SetupOptions {
  command?: Partial<PreConnectCommand>;
  respond: Respond;
  /** The password the server accepts. */
  serverPassword?: string;
  config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
}

function setup(options: SetupOptions) {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-leaks-'));
  dirs.push(dir);
  const store = createSqliteStore(path.join(dir, 'suite.db'));
  store.connections.save(
    connectionConfig({ preConnect: preConnectCommand(options.command), ...options.config }),
  );
  store.secrets.set('conn-1', 'dbPassword', { ciphertext: 'enc:stored-pw', backend: 'keychain' });
  const fake = createFakeDriver({ password: options.serverPassword ?? CANARY });
  const events = recordingEvents();
  const { logger, calls } = spyLogger();
  const prompts = createPromptManager({ events });
  const { main } = fakeMain();
  const drivers = createDriverRegistry([fake.descriptor]);
  const command = fakeCommand(options.respond);
  let clock = 1_000_000;
  const manager = createConnectionManager({
    store,
    secrets: createSecretBroker({ store, main, prompts, logger, drivers }),
    drivers,
    events,
    logger,
    prompts,
    ssh: fakeSsh(),
    egress: createEgressGate({ sink: memoryLedgerSink() }),
    applicationName: 'App',
    main,
    safety: createSafetyGate({ store }),
    savedGrants: savedGrants(store),
    readFile: () => Promise.reject(new Error('no files')),
    preConnect: { spawn: command.spawn, kill: command.kill, now: () => clock, build: buildDeps() },
  });
  /** Every byte the app store wrote (the database and its journal files). */
  const storeBytes = (): string => {
    store.close();
    return readdirSync(dir)
      .map((name) => readFileSync(path.join(dir, name)).toString('latin1'))
      .join('\n');
  };
  return {
    fake,
    manager,
    events,
    command,
    logs: calls,
    storeBytes,
    advance: (ms: number) => (clock += ms),
  };
}

async function failure(promise: Promise<unknown>): Promise<SuiteError> {
  try {
    await promise;
  } catch (error) {
    if (isSuiteError(error)) return error;
    throw error;
  }
  throw new Error('Expected a failure');
}

/** No part of `error` holds the canary. */
function expectClean(error: SuiteError, canary = CANARY): void {
  for (const text of [error.message, error.detail ?? '', error.hint ?? '', JSON.stringify(error)])
    expect(text).not.toContain(canary);
}

/** Nothing outside the sealed credentials holds the canary. */
function expectNowhere(env: ReturnType<typeof setup>, canary = CANARY): void {
  expect(env.logs()).not.toContain(canary);
  expect(JSON.stringify(env.events.sent)).not.toContain(canary);
  expect(JSON.stringify(env.manager.debugState())).not.toContain(canary);
  expect(env.storeBytes()).not.toContain(canary);
}

describe('pre-connect output leaks (§7.4 row 9)', () => {
  it('a password output signs in, and goes nowhere else: open, sessions, a reconnect, a tool, close', async () => {
    const env = setup({ respond: printing(`${CANARY}\n`) });
    await env.manager.open('conn-1', windowA);
    const tab = await env.manager.session('conn-1', 'tab:t1');
    await tab.execute('SELECT 1 AS a', run());
    env.fake.server.dropAllSessions();
    await tab.execute('SELECT 1 AS a', run());
    expect(JSON.stringify(env.manager.debugState())).not.toContain(CANARY);
    // No runtime object holds the plaintext: the credentials and the password are sealed.
    expect(
      JSON.stringify(runtimeInternals({ connections: env.manager }).connections.ready('conn-1')),
    ).not.toContain(CANARY);
    await expect(env.manager.toolEndpoint('conn-1', null, windowA)).resolves.toMatchObject({
      password: CANARY,
    });
    await env.manager.close('conn-1', windowA);
    expect(env.command.spawn).toHaveBeenCalledTimes(2);
    expectNowhere(env);
  });

  it('a credentials user the server refuses is masked in the sign-in error and the error state', async () => {
    const user = `${CANARY}-user`;
    const env = setup({
      command: { output: 'credentials' },
      respond: printing(JSON.stringify({ username: user, password: `${CANARY}-pw` })),
      serverPassword: 'something-else',
    });
    const error = await failure(env.manager.open('conn-1', windowA));
    expect(error).toMatchObject({ code: 'AUTH_FAILED' });
    // The fake driver names the user it tried, as real servers do.
    expect(error.message).toBe('password authentication failed for user "***"');
    expectClean(error);
    expectNowhere(env);
  });

  it('a failing run whose error output repeats its output: TOOL_FAILED with the canary masked everywhere', async () => {
    const env = setup({
      respond: (child) =>
        setImmediate(() => child.finish(1, `${CANARY}\n`, `error: ${CANARY} was refused (${CANARY})\n`)),
    });
    const error = await failure(env.manager.open('conn-1', windowA));
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { phase: 'preConnect', exitCode: 1 } });
    expect(error.detail).toContain('was refused');
    expectClean(error);
    const state = env.events.of('connection.state').at(-1)?.payload as { state: string; error: SuiteError };
    expect(state).toMatchObject({ state: 'error', error: { code: 'TOOL_FAILED' } });
    expectClean(state.error);
    expectNowhere(env);
  });

  it('an unreadable credentials output fails without echoing it', async () => {
    const env = setup({ command: { output: 'credentials' }, respond: printing(`not json: ${CANARY}`) });
    const error = await failure(env.manager.open('conn-1', windowA));
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { phase: 'preConnect' } });
    expectClean(error);
    expectNowhere(env);
  });

  it('a re-run after AUTH_FAILED that fails leaves both outputs nowhere', async () => {
    const renewed = `${CANARY}-renewed`;
    let runs = 0;
    const env = setup({
      respond: (child) =>
        setImmediate(() =>
          runs++ === 0
            ? child.finish(0, `${CANARY}\n`)
            : child.finish(255, `${renewed}\n`, `${renewed}: token for ${CANARY} expired`),
        ),
    });
    await env.manager.open('conn-1', windowA);
    env.fake.server.options.password = 'next-token';
    env.advance(30_000);
    const error = await failure(env.manager.session('conn-1', 'tab:t1'));
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { phase: 'preConnect', exitCode: 255 } });
    expectClean(error);
    expectClean(error, renewed);
    await env.manager.close('conn-1', windowA);
    expect(env.logs()).not.toContain(renewed);
    expectNowhere(env);
  });
});
