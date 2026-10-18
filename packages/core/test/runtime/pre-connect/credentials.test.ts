import { createMainClient, createMainServer, createMemoryPair, type MainClient } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { isSuiteError, type ConnectionConfig, type SuiteError } from '@suite/contracts';

import {
  createPreConnectCredentials,
  RERUN_GUARD_MS,
  type PreConnectCredentialsDeps,
} from '#core/runtime/pre-connect/credentials';
import { createMemoryStore } from '#core/store/memory';
import { connectionConfig, fakeMain, recordingLogger } from '../fakes';
import { buildDeps, fakeCommand, preConnectCommand, printing, waiting, type Respond } from './fakes';

// Database 1.x §7.1 "When it runs", §7.3 credentials.ts, §7.4 row 9: a connection's sealed credentials from its
// pre-connect command. One run per opening (single-flight), one re-run after AUTH_FAILED unless the last run is under
// 30 s old, a fresh run for tools; the output lives sealed in memory only, and the logs carry no part of it.

const context = () => ({ signal: new AbortController().signal, windowId: 'w1' });

/** A core with no main process: every main.* call answers UNSUPPORTED. */
function detachedMain(): MainClient {
  const [client, server] = createMemoryPair();
  createMainServer({ handlers: {} }).connect(server);
  return createMainClient(client);
}

interface SetupOptions {
  config?: Partial<Omit<ConnectionConfig, 'storedSecrets'>>;
  respond?: Respond;
  main?: MainClient;
  confirm?: boolean;
}

function setup(options: SetupOptions = {}) {
  const store = createMemoryStore();
  const logger = recordingLogger();
  const command = fakeCommand(options.respond);
  const fake = fakeMain({ confirmCommand: options.confirm ?? true });
  let clock = 1_000_000;
  const deps: PreConnectCredentialsDeps = {
    store,
    main: options.main ?? fake.main,
    logger,
    build: buildDeps(),
    spawn: command.spawn,
    kill: command.kill,
    now: () => clock,
  };
  const config = {
    ...connectionConfig({ preConnect: preConnectCommand(), ...options.config }),
    storedSecrets: [],
  };
  const credentials = createPreConnectCredentials(config, deps);
  return {
    ...command,
    store,
    logger,
    credentials,
    confirmations: fake.confirmations,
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

describe('pre-connect credentials: runs', () => {
  it('runs once for two concurrent ensure calls, and gives the first line as the password', async () => {
    const env = setup();
    await Promise.all([env.credentials.ensure(context()), env.credentials.ensure(context())]);
    expect(env.spawn).toHaveBeenCalledTimes(1);
    expect(env.credentials.password()).toBe('token-1');
    expect(env.credentials.user()).toBeNull();
  });

  it('doesn’t run again for an ensure after a successful run', async () => {
    const env = setup();
    await env.credentials.ensure(context());
    await env.credentials.ensure(context());
    expect(env.spawn).toHaveBeenCalledTimes(1);
  });

  it('runs the program it resolved, with the configured values in its arguments', async () => {
    const env = setup();
    await env.credentials.ensure(context());
    const [program, args] = env.spawn.mock.calls[0]!;
    expect(program).toBe('/usr/local/bin/token');
    expect(args).toEqual(['--host', 'db.internal', '--user', 'alice']);
  });

  it('reads the user and password of a credentials output; both stay sealed', async () => {
    const env = setup({
      config: { preConnect: preConnectCommand({ output: 'credentials' }) },
      respond: printing('{"data":{"username":"v-reader-1","password":"pw-1"}}'),
    });
    await env.credentials.ensure(context());
    expect(env.credentials.user()).toBe('v-reader-1');
    expect(env.credentials.password()).toBe('pw-1');
    expect(JSON.stringify(env.credentials)).toBe('"[sealed]"');
    expect(JSON.stringify({ credentials: env.credentials })).not.toContain('pw-1');
  });

  it('only has to succeed with output none: no password, no user', async () => {
    const env = setup({ config: { preConnect: preConnectCommand({ output: 'none' }) } });
    await env.credentials.ensure(context());
    expect(env.credentials.password()).toBeNull();
    expect(env.credentials.user()).toBeNull();
    expect(env.credentials.signsIn).toBe(false);
  });

  it('runs again for fresh, which gets the newer output', async () => {
    const env = setup({ respond: printing('token-1\n', 'token-2\n') });
    await env.credentials.ensure(context());
    await env.credentials.fresh(context());
    expect(env.spawn).toHaveBeenCalledTimes(2);
    expect(env.credentials.password()).toBe('token-2');
  });

  it('counts successful runs, so a caller can tell newer values from the ones it used', async () => {
    const env = setup({ respond: printing('token-1\n', 'token-2\n') });
    expect(env.credentials.runs).toBe(0);
    await env.credentials.ensure(context());
    expect(env.credentials.runs).toBe(1);
    await env.credentials.fresh(context());
    expect(env.credentials.runs).toBe(2);
  });
});

describe('pre-connect credentials: the AUTH_FAILED re-run', () => {
  it('doesn’t re-run within 30 s of the last run, and re-runs once after', async () => {
    const env = setup({ respond: printing('token-1\n', 'token-2\n') });
    await env.credentials.ensure(context());
    env.advance(RERUN_GUARD_MS - 1);
    await expect(env.credentials.rerunAfterAuthFailure(context())).resolves.toBe(false);
    expect(env.spawn).toHaveBeenCalledTimes(1);
    env.advance(1);
    await expect(env.credentials.rerunAfterAuthFailure(context())).resolves.toBe(true);
    expect(env.spawn).toHaveBeenCalledTimes(2);
    expect(env.credentials.password()).toBe('token-2');
    // The re-run is now the last run: a third failure within 30 s of it doesn't run again.
    await expect(env.credentials.rerunAfterAuthFailure(context())).resolves.toBe(false);
    expect(env.spawn).toHaveBeenCalledTimes(2);
  });

  it('runs once for concurrent re-runs, and both see it ran', async () => {
    const env = setup({ respond: printing('token-1\n', 'token-2\n') });
    await env.credentials.ensure(context());
    env.advance(RERUN_GUARD_MS);
    const both = await Promise.all([
      env.credentials.rerunAfterAuthFailure(context()),
      env.credentials.rerunAfterAuthFailure(context()),
    ]);
    expect(both).toEqual([true, true]);
    expect(env.spawn).toHaveBeenCalledTimes(2);
  });

  it('rejects with the command’s error when the re-run fails, keeping the values it had', async () => {
    let runs = 0;
    const env = setup({
      respond: (child) =>
        setImmediate(() => (runs++ === 0 ? child.finish(0, 'token-1\n') : child.finish(3, '', 'expired'))),
    });
    await env.credentials.ensure(context());
    env.advance(RERUN_GUARD_MS);
    expect(await failure(env.credentials.rerunAfterAuthFailure(context()))).toMatchObject({
      code: 'TOOL_FAILED',
      data: { phase: 'preConnect', exitCode: 3 },
    });
    expect(env.credentials.password()).toBe('token-1');
  });

  it('doesn’t re-run within 30 s of a run that failed, and re-runs after', async () => {
    let runs = 0;
    const env = setup({
      respond: (child) =>
        setImmediate(() => {
          const run = runs++;
          if (run === 1) child.finish(3, '', 'expired');
          else child.finish(0, `token-${run + 1}\n`);
        }),
    });
    await env.credentials.ensure(context());
    env.advance(RERUN_GUARD_MS);
    await expect(env.credentials.rerunAfterAuthFailure(context())).rejects.toMatchObject({
      code: 'TOOL_FAILED',
    });
    expect(env.spawn).toHaveBeenCalledTimes(2);
    // The failed run is the last run: under 30 s after it, nothing runs.
    env.advance(RERUN_GUARD_MS - 1);
    await expect(env.credentials.rerunAfterAuthFailure(context())).resolves.toBe(false);
    expect(env.spawn).toHaveBeenCalledTimes(2);
    env.advance(1);
    await expect(env.credentials.rerunAfterAuthFailure(context())).resolves.toBe(true);
    expect(env.spawn).toHaveBeenCalledTimes(3);
    expect(env.credentials.password()).toBe('token-3');
  });

  it('runs for ensure after a failed run, whenever it failed: ensure waits for a successful run', async () => {
    let runs = 0;
    const env = setup({
      respond: (child) =>
        setImmediate(() => (runs++ === 0 ? child.finish(3, '', 'nope') : child.finish(0, 'tok\n'))),
    });
    await expect(env.credentials.ensure(context())).rejects.toMatchObject({ code: 'TOOL_FAILED' });
    await env.credentials.ensure(context());
    expect(env.spawn).toHaveBeenCalledTimes(2);
    expect(env.credentials.password()).toBe('tok');
  });
});

describe('pre-connect credentials: clear and cancel', () => {
  it('clear drops the values', async () => {
    const env = setup();
    await env.credentials.ensure(context());
    env.credentials.clear();
    expect(env.credentials.password()).toBeNull();
    expect(env.credentials.user()).toBeNull();
  });

  it('discards the result of a run in flight when cleared, and rejects it with CANCELLED', async () => {
    const env = setup({ respond: waiting });
    const ensured = env.credentials.ensure(context());
    const outcome = failure(ensured);
    await vi.waitFor(() => expect(env.children).toHaveLength(1));
    env.credentials.clear();
    env.children[0]!.finish(0, 'token-late\n');
    expect(await outcome).toMatchObject({ code: 'CANCELLED', data: { phase: 'preConnect' } });
    expect(env.credentials.password()).toBeNull();
    // Nothing was kept, so the next ensure runs again.
    env.children.length = 0;
    const again = env.credentials.ensure(context());
    await vi.waitFor(() => expect(env.children).toHaveLength(1));
    env.children[0]!.finish(0, 'token-2\n');
    await again;
    expect(env.credentials.password()).toBe('token-2');
  });

  it('cancels the run and kills its tree when the context’s signal aborts', async () => {
    const env = setup({ respond: waiting });
    const controller = new AbortController();
    const outcome = failure(env.credentials.ensure({ signal: controller.signal, windowId: null }));
    await vi.waitFor(() => expect(env.children).toHaveLength(1));
    controller.abort();
    expect(await outcome).toMatchObject({ code: 'CANCELLED', data: { phase: 'preConnect' } });
    expect(env.kill).toHaveBeenCalledTimes(1);
  });
});

describe('pre-connect credentials: confirmation', () => {
  it('asks once across ensure and fresh: the approval is stored by hash', async () => {
    const env = setup();
    await env.credentials.ensure(context());
    await env.credentials.fresh(context());
    expect(env.confirmations).toHaveLength(1);
    expect(env.confirmations[0]).toMatchObject({
      windowId: 'w1',
      connectionName: 'Fake',
      destination: 'alice@db.internal:5432/postgres',
      program: '/usr/local/bin/token',
    });
  });

  it('never spawns when the user declines (PROMPT_CANCELLED)', async () => {
    const env = setup({ confirm: false });
    expect(await failure(env.credentials.ensure(context()))).toMatchObject({
      code: 'PROMPT_CANCELLED',
      data: { phase: 'preConnect' },
    });
    expect(env.spawn).not.toHaveBeenCalled();
  });

  it('never spawns without a main process to ask (UNSUPPORTED)', async () => {
    const env = setup({ main: detachedMain() });
    expect(await failure(env.credentials.ensure(context()))).toMatchObject({
      code: 'UNSUPPORTED',
      data: { phase: 'preConnect' },
    });
    expect(env.spawn).not.toHaveBeenCalled();
  });

  it('names the destination from the configured values: the default port, no user or database when blank', async () => {
    const env = setup({
      config: { port: null, user: null, database: null, preConnect: preConnectCommand({ args: [] }) },
    });
    await env.credentials.ensure(context());
    expect(env.confirmations[0]?.destination).toBe('db.internal:5432');
  });

  it('clamps a long user and database so the host stays in the destination', async () => {
    const env = setup({ config: { user: 'u'.repeat(900), database: 'd'.repeat(900) } });
    await env.credentials.ensure(context());
    const destination = env.confirmations[0]?.destination ?? '';
    expect(destination).toContain('@db.internal:5432/');
    expect(destination.length).toBeLessThanOrEqual(1_000);
  });
});

describe('pre-connect credentials: failures and logs', () => {
  it('rejects with the command’s error as it is, and logs only the connection and the code', async () => {
    const env = setup({
      respond: (child) => setImmediate(() => child.finish(255, 'token-x\n', 'token-x failed')),
    });
    const error = await failure(env.credentials.ensure(context()));
    expect(error).toMatchObject({ code: 'TOOL_FAILED', data: { phase: 'preConnect', exitCode: 255 } });
    expect(env.logger.lines.map((line) => JSON.parse(line) as unknown)).toEqual([
      {
        level: 'warn',
        message: 'Pre-connect command failed',
        fields: { connectionId: 'conn-1', code: 'TOOL_FAILED' },
      },
    ]);
  });

  it('logs a run with the connection id, exit code and duration only', async () => {
    const env = setup();
    await env.credentials.ensure(context());
    const lines = env.logger.lines.map(
      (line) => JSON.parse(line) as { level: string; message: string; fields: Record<string, unknown> },
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 'info', message: 'Pre-connect command ran' });
    expect(Object.keys(lines[0]!.fields).sort()).toEqual(['connectionId', 'durationMs', 'exitCode']);
    expect(lines[0]!.fields).toMatchObject({ connectionId: 'conn-1', exitCode: 0 });
    const all = env.logger.lines.join('\n');
    for (const text of ['token-1', '/usr/local/bin/token', 'db.internal', 'AWS_PROFILE', 'dev'])
      expect(all).not.toContain(text);
  });

  it('scrubs the configured user from the error output', async () => {
    const env = setup({ respond: (child) => setImmediate(() => child.finish(1, '', 'no access for alice')) });
    const error = await failure(env.credentials.ensure(context()));
    expect(error.detail).toBe('no access for ***');
  });

  it('fails before spawning, with INVALID_INPUT, when a placeholder has no value', async () => {
    const env = setup({
      config: { database: null, preConnect: preConnectCommand({ args: ['{database}'] }) },
    });
    expect(await failure(env.credentials.ensure(context()))).toMatchObject({
      code: 'INVALID_INPUT',
      data: { phase: 'preConnect', placeholder: 'database' },
    });
    expect(env.spawn).not.toHaveBeenCalled();
    expect(env.confirmations).toHaveLength(0);
  });
});
