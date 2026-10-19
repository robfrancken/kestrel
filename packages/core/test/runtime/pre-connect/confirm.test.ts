import { withBrand } from '@suite/brand';
import { isSuiteError, type MainMethods, type SuiteError } from '@suite/contracts';
import { createMainClient, createMainServer, createMemoryPair, type MainClient } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { invocationHash, type Invocation } from '#core/runtime/pre-connect/command';
import { ensureApproved } from '#core/runtime/pre-connect/confirm';
import { createMemoryStore } from '#core/store/memory';

// Database 1.x amendment 2: a new or changed pre-connect command runs only once main's native dialog approved it. The
// approval is stored by invocation hash, only after the user chose Run; without a main process nothing is approved. A
// decline holds for the core's session (ROB-121, the security review of #115): the dialog isn't shown again for that
// invocation until a restart.

type ConfirmParams = MainMethods['main.confirmCommand']['params'];

const DECLINED_HINT = withBrand('Change the pre-connect command, or restart {brand} to be asked again');

const ARG_CANARY = 'arg-canary-91c2';
const ENV_CANARY = 'env-canary-4be7';

const invocation = (patch: Partial<Invocation> = {}): Invocation => ({
  program: '/opt/homebrew/bin/aws',
  args: ['rds', 'generate-db-auth-token', '--hostname', 'db.example.com', ARG_CANARY],
  env: { AWS_PROFILE: ENV_CANARY },
  dbEnv: { SUITE_DB_ENGINE: 'postgres', SUITE_DB_HOST: 'db.example.com' },
  pathEnv: '/usr/bin:/bin:/opt/homebrew/bin',
  cwd: '/Users/ada',
  output: 'password',
  timeoutMs: 30_000,
  ...patch,
});

/** A main process whose dialog answers `answer` (or waits for its signal when 'wait'); records every request. */
function fakeMain(answer: boolean | 'wait' | 'throw' = true) {
  const calls: ConfirmParams[] = [];
  const signals: AbortSignal[] = [];
  const [client, server] = createMemoryPair();
  createMainServer({
    handlers: {
      'main.confirmCommand': (params, { signal }) => {
        calls.push(params);
        signals.push(signal);
        if (answer === 'throw') throw new Error('The dialog could not be shown');
        if (answer !== 'wait') return { confirmed: answer };
        return new Promise<never>(() => undefined);
      },
    },
  }).connect(server);
  return { main: createMainClient(client), calls, signals };
}

/** A core with no main process (start.ts's detachedMainClient): every main.* call answers UNSUPPORTED. */
function detachedMain(): MainClient {
  const [client, server] = createMemoryPair();
  createMainServer({ handlers: {} }).connect(server);
  return createMainClient(client);
}

const context = (patch: Partial<Parameters<typeof ensureApproved>[1]> = {}) => ({
  connectionName: 'shop-prod',
  destination: 'app@db.example.com:5432/shop',
  windowId: 'w1',
  signal: new AbortController().signal,
  ...patch,
});

async function failure(promise: Promise<unknown>): Promise<SuiteError> {
  try {
    await promise;
  } catch (error) {
    if (isSuiteError(error)) return error;
    throw error;
  }
  throw new Error('Expected a failure');
}

/** Neither the arguments nor the variables may appear in an error. */
function expectNoCommandIn(error: SuiteError): void {
  const text = JSON.stringify(error);
  expect(text).not.toContain(ARG_CANARY);
  expect(text).not.toContain(ENV_CANARY);
}

describe('ensureApproved', () => {
  it('asks main once for a new invocation, and stores its hash only after the user chose Run', async () => {
    const store = createMemoryStore();
    const add = vi.spyOn(store.programApprovals, 'add');
    let asked = 0;
    const [client, server] = createMemoryPair();
    createMainServer({
      handlers: {
        'main.confirmCommand': () => {
          asked++;
          // Nothing is stored while the dialog is open.
          expect(add).not.toHaveBeenCalled();
          return { confirmed: true };
        },
      },
    }).connect(server);
    await ensureApproved(invocation(), context(), { store, main: createMainClient(client) });
    expect(asked).toBe(1);
    expect(add).toHaveBeenCalledExactlyOnceWith(invocationHash(invocation()));
    expect(store.programApprovals.has(invocationHash(invocation()))).toBe(true);
  });

  it('runs an approved invocation again without asking', async () => {
    const store = createMemoryStore();
    const { main, calls } = fakeMain(true);
    await ensureApproved(invocation(), context(), { store, main });
    await ensureApproved(invocation(), context({ windowId: 'w2', connectionName: 'renamed' }), {
      store,
      main,
    });
    expect(calls).toHaveLength(1);
  });

  it('asks again when one argument, a variable, the folder or the program changes', async () => {
    const store = createMemoryStore();
    const { main, calls } = fakeMain(true);
    await ensureApproved(invocation(), context(), { store, main });
    const changed = [
      invocation({ args: ['rds', 'generate-db-auth-token', '--hostname', 'db.example.org', ARG_CANARY] }),
      invocation({ env: { AWS_PROFILE: 'staging' } }),
      invocation({ cwd: '/tmp' }),
      invocation({ program: '/usr/local/bin/aws' }),
    ];
    for (const next of changed) await ensureApproved(next, context(), { store, main });
    expect(calls.map((call) => call.args[3])).toEqual([
      'db.example.com',
      'db.example.org',
      'db.example.com',
      'db.example.com',
      'db.example.com',
    ]);
    expect(calls).toHaveLength(5);
  });

  it('sends main the program, the arguments, the user’s variables (not SUITE_DB_*), the folder and the window', async () => {
    const { main, calls } = fakeMain(true);
    await ensureApproved(invocation(), context(), { store: createMemoryStore(), main });
    expect(calls).toEqual([
      {
        windowId: 'w1',
        connectionName: 'shop-prod',
        destination: 'app@db.example.com:5432/shop',
        program: '/opt/homebrew/bin/aws',
        args: ['rds', 'generate-db-auth-token', '--hostname', 'db.example.com', ARG_CANARY],
        env: { AWS_PROFILE: ENV_CANARY },
        cwd: '/Users/ada',
      },
    ]);
  });

  it('cuts the connection name and the destination to the contract’s limits', async () => {
    const { main, calls } = fakeMain(true);
    await ensureApproved(
      invocation(),
      context({ windowId: null, connectionName: 'n'.repeat(300), destination: 'd'.repeat(2_000) }),
      { store: createMemoryStore(), main },
    );
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call?.windowId).toBeNull();
    expect(call?.connectionName.length).toBeLessThanOrEqual(200);
    expect(call?.connectionName.startsWith('n'.repeat(150))).toBe(true);
    expect(call?.destination.length).toBeLessThanOrEqual(1_000);
    expect(call?.destination.startsWith('d'.repeat(900))).toBe(true);
  });

  // A native message box doesn't scroll: more than this can't be reviewed (security review M1).
  it('refuses to ask when the dialog would show over 2,048 characters, counting every piece it shows', async () => {
    const store = createMemoryStore();
    const { main, calls } = fakeMain(true);
    // The program, the folder and `AWS_PROFILE=<value>` count as well as the arguments.
    const fixed = '/opt/homebrew/bin/aws'.length + '/Users/ada'.length + `AWS_PROFILE=${ENV_CANARY}`.length;
    const sized = (length: number) =>
      invocation({ args: [ARG_CANARY, 'a'.repeat(length - fixed - ARG_CANARY.length)] });
    await ensureApproved(sized(2_048), context(), { store, main });
    expect(calls).toHaveLength(1);
    const longValue = invocation({ args: [], env: { AWS_PROFILE: 'v'.repeat(2_048) } });
    for (const over of [sized(2_049), longValue]) {
      const error = await failure(ensureApproved(over, context(), { store, main }));
      expect(error).toMatchObject({
        code: 'INVALID_INPUT',
        data: { phase: 'preConnect', reason: 'tooLongToConfirm' },
      });
      expect(error.hint).toMatch(/script/);
      expectNoCommandIn(error);
      expect(store.programApprovals.has(invocationHash(over))).toBe(false);
    }
    expect(calls).toHaveLength(1);
  });

  it('refuses to ask when the dialog would show over 40 lines: the program, the folder, each argument and variable', async () => {
    const store = createMemoryStore();
    const { main, calls } = fakeMain(true);
    const args = (n: number) => Array.from({ length: n }, (_, at) => `a${at}`);
    const variables = (n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, at) => [`V${at}`, 'x']));
    // 2 + 37 arguments + 1 variable, and 2 + 38 variables: 40 lines each.
    await ensureApproved(invocation({ args: args(37) }), context(), { store, main });
    await ensureApproved(invocation({ args: [], env: variables(38) }), context(), { store, main });
    expect(calls).toHaveLength(2);
    for (const over of [invocation({ args: args(38) }), invocation({ args: [], env: variables(39) })]) {
      const error = await failure(ensureApproved(over, context(), { store, main }));
      expect(error).toMatchObject({
        code: 'INVALID_INPUT',
        data: { phase: 'preConnect', reason: 'tooLongToConfirm' },
      });
    }
    expect(calls).toHaveLength(2);
  });

  it('declined: PROMPT_CANCELLED with the phase; the next run is refused without the dialog', async () => {
    const store = createMemoryStore();
    const { main, calls } = fakeMain(false);
    const error = await failure(ensureApproved(invocation(), context(), { store, main }));
    expect(error).toMatchObject({ code: 'PROMPT_CANCELLED', data: { phase: 'preConnect' } });
    expectNoCommandIn(error);
    expect(store.programApprovals.has(invocationHash(invocation()))).toBe(false);
    const again = await failure(ensureApproved(invocation(), context({ windowId: 'w2' }), { store, main }));
    expect(again).toMatchObject({
      code: 'PROMPT_CANCELLED',
      message: "The pre-connect command wasn't approved",
      hint: DECLINED_HINT,
      data: { phase: 'preConnect' },
    });
    expectNoCommandIn(again);
    expect(calls).toHaveLength(1);
    expect(store.programApprovals.has(invocationHash(invocation()))).toBe(false);
  });

  it('after a decline, a changed argument, variable, folder or program still asks', async () => {
    const store = createMemoryStore();
    const { main, calls } = fakeMain(false);
    await failure(ensureApproved(invocation(), context(), { store, main }));
    const changed = [
      invocation({ args: ['rds', 'generate-db-auth-token', '--hostname', 'db.example.org', ARG_CANARY] }),
      invocation({ env: { AWS_PROFILE: 'staging' } }),
      invocation({ cwd: '/tmp' }),
      invocation({ program: '/usr/local/bin/aws' }),
    ];
    for (const next of changed) await failure(ensureApproved(next, context(), { store, main }));
    expect(calls).toHaveLength(5);
    // Each of them declined in turn, and none asked again.
    for (const next of [invocation(), ...changed])
      expect(await failure(ensureApproved(next, context(), { store, main }))).toMatchObject({
        code: 'PROMPT_CANCELLED',
        hint: DECLINED_HINT,
      });
    expect(calls).toHaveLength(5);
  });

  it('a decline holds back nothing approved since, and a new core (a new store) asks again', async () => {
    const declining = fakeMain(false);
    const store = createMemoryStore();
    await failure(ensureApproved(invocation(), context(), { store, main: declining.main }));
    await failure(
      ensureApproved(invocation(), context(), { store: createMemoryStore(), main: declining.main }),
    );
    expect(declining.calls).toHaveLength(2);
    store.programApprovals.add(invocationHash(invocation()));
    await ensureApproved(invocation(), context(), { store, main: declining.main });
    expect(declining.calls).toHaveLength(2);
  });

  it('cancelling, no main and a failing dialog are not remembered as a decline', async () => {
    const store = createMemoryStore();
    const broken = fakeMain('throw');
    for (const main of [detachedMain(), broken.main])
      expect(await failure(ensureApproved(invocation(), context(), { store, main }))).toMatchObject({
        code: 'UNSUPPORTED',
      });
    expect(
      await failure(
        ensureApproved(invocation(), context({ signal: AbortSignal.abort() }), {
          store,
          main: fakeMain(false).main,
        }),
      ),
    ).toMatchObject({ code: 'CANCELLED' });
    const waiting = fakeMain('wait');
    const controller = new AbortController();
    const pending = failure(
      ensureApproved(invocation(), context({ signal: controller.signal }), { store, main: waiting.main }),
    );
    await vi.waitFor(() => expect(waiting.calls).toHaveLength(1));
    controller.abort();
    expect(await pending).toMatchObject({ code: 'CANCELLED', data: { phase: 'preConnect' } });
    const { main, calls } = fakeMain(true);
    await ensureApproved(invocation(), context(), { store, main });
    expect(calls).toHaveLength(1);
    expect(store.programApprovals.has(invocationHash(invocation()))).toBe(true);
  });

  it('approves only a literal true: a truthy answer of another type is not approval', async () => {
    for (const confirmed of ['yes', 'true', 1, {}, [true]]) {
      // A store each: a decline holds for the store's session.
      const store = createMemoryStore();
      const [client, server] = createMemoryPair();
      let asked = 0;
      // The production client skips result validation, so a malformed answer reaches ensureApproved as is.
      createMainServer({
        handlers: {
          'main.confirmCommand': () => {
            asked++;
            return { confirmed: confirmed as unknown as boolean };
          },
        },
      }).connect(server);
      const error = await failure(
        ensureApproved(invocation(), context(), { store, main: createMainClient(client) }),
      );
      expect(error, JSON.stringify(confirmed)).toMatchObject({
        code: 'PROMPT_CANCELLED',
        data: { phase: 'preConnect' },
      });
      expect(asked).toBe(1);
      expect(store.programApprovals.has(invocationHash(invocation()))).toBe(false);
    }
  });

  it('with no main process (UNSUPPORTED): refused as UNSUPPORTED with the phase, nothing stored', async () => {
    const store = createMemoryStore();
    const error = await failure(ensureApproved(invocation(), context(), { store, main: detachedMain() }));
    expect(error).toMatchObject({ code: 'UNSUPPORTED', data: { phase: 'preConnect' } });
    expect(error.message).toContain('confirmation dialog');
    expectNoCommandIn(error);
    expect(store.programApprovals.has(invocationHash(invocation()))).toBe(false);
  });

  it('when main is unreachable or its dialog fails: UNSUPPORTED with the phase, nothing stored', async () => {
    const store = createMemoryStore();
    const gone = fakeMain(true);
    gone.main.close();
    const broken = fakeMain('throw');
    for (const main of [gone.main, broken.main]) {
      const error = await failure(ensureApproved(invocation(), context(), { store, main }));
      expect(error).toMatchObject({ code: 'UNSUPPORTED', data: { phase: 'preConnect' } });
      expectNoCommandIn(error);
    }
    expect(broken.calls).toHaveLength(1);
    expect(store.programApprovals.has(invocationHash(invocation()))).toBe(false);
  });

  it('cancelled while the dialog is open: CANCELLED with the phase, the dialog told to close, nothing stored', async () => {
    const store = createMemoryStore();
    const { main, calls, signals } = fakeMain('wait');
    const controller = new AbortController();
    const pending = failure(
      ensureApproved(invocation(), context({ signal: controller.signal }), { store, main }),
    );
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    controller.abort();
    expect(await pending).toMatchObject({ code: 'CANCELLED', data: { phase: 'preConnect' } });
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    expect(store.programApprovals.has(invocationHash(invocation()))).toBe(false);
  });

  it('already cancelled: CANCELLED with the phase, without asking, even for an approved invocation', async () => {
    const store = createMemoryStore();
    const { main, calls } = fakeMain(true);
    const signal = AbortSignal.abort();
    expect(await failure(ensureApproved(invocation(), context({ signal }), { store, main }))).toMatchObject({
      code: 'CANCELLED',
      data: { phase: 'preConnect' },
    });
    expect(calls).toEqual([]);
    expect(store.programApprovals.has(invocationHash(invocation()))).toBe(false);
    store.programApprovals.add(invocationHash(invocation()));
    expect(await failure(ensureApproved(invocation(), context({ signal }), { store, main }))).toMatchObject({
      code: 'CANCELLED',
    });
  });
});
