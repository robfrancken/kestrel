import { PassThrough } from 'node:stream';

import { suiteError } from '@suite/contracts';
import type { SshProcess, SshSession } from '@suite/ssh';
import { describe, expect, it, vi } from 'vitest';

import { createServerRunner, serverCommand } from '../../src/applets/code/runners/server';
import type { RunContext } from '../../src/applets/code/runners/types';

// The server runner (run-code design §3.3) over a fake SSH session.

const ctx: RunContext = {
  interpreter: 'php',
  interpreterArgs: ['-d', 'display_errors=stderr'],
  pidToken: 'ab',
  timeoutSeconds: 30,
  origin: { id: 1 } as never,
  signal: new AbortController().signal,
};

function fakeSession() {
  let finish: (value: { code: number | null; signal: string | null }) => void = () => undefined;
  const remote: SshProcess = {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exited: new Promise((resolve) => (finish = resolve)),
    kill: vi.fn(() => finish({ code: null, signal: 'KILL' })),
  };
  const session = {
    exec: vi.fn(),
    spawn: vi.fn(async () => remote),
    close: vi.fn(async () => undefined),
  } satisfies SshSession;
  return { session, remote, finish: (code: number) => finish({ code, signal: null }) };
}

describe('serverCommand', () => {
  it('quotes the path and uses timeout when the server has it', () => {
    expect(serverCommand("/var/www/it's", ['php', '-d', 'display_errors=stderr'], 30)).toBe(
      "cd '/var/www/it'\\''s' && if command -v timeout >/dev/null 2>&1; " +
        "then exec timeout --signal=KILL 31 'php' '-d' 'display_errors=stderr'; " +
        "else exec 'php' '-d' 'display_errors=stderr'; fi",
    );
  });
});

describe('server runner', () => {
  it('opens a session, spawns the command and closes the session when it exits', async () => {
    const { session, finish } = fakeSession();
    const open = vi.fn(async () => session);
    const process = await createServerRunner(open).start(
      { kind: 'server', serverId: 's1', path: '/app' },
      ctx,
    );
    expect(open).toHaveBeenCalledWith('s1', ctx.origin, ctx.signal);
    expect(session.spawn).toHaveBeenCalledWith(
      serverCommand('/app', ['php', '-d', 'display_errors=stderr'], 30),
      {
        signal: ctx.signal,
      },
    );
    finish(0);
    expect(await process.exited).toEqual({ code: 0, signal: null });
    await vi.waitFor(() => expect(session.close).toHaveBeenCalled());
  });

  it('kills the channel and closes the session', async () => {
    const { session, remote } = fakeSession();
    const process = await createServerRunner(async () => session).start(
      { kind: 'server', serverId: 's1', path: '/app' },
      ctx,
    );
    await Promise.all([process.kill(), process.kill()]);
    expect(remote.kill).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it('turns a connection error into sshFailed with its code, never a secret', async () => {
    const open = vi.fn(async () => {
      throw suiteError('SSH_AUTH_FAILED', 'Authentication failed for deploy@web-1');
    });
    const failure = createServerRunner(open).start({ kind: 'server', serverId: 's1', path: '/app' }, ctx);
    await expect(failure).rejects.toMatchObject({
      status: 'sshFailed',
      detail: 'SSH_AUTH_FAILED: Authentication failed for deploy@web-1',
    });
  });

  it('closes the session when the spawn fails', async () => {
    const { session } = fakeSession();
    session.spawn.mockRejectedValueOnce(suiteError('SSH_CHANNEL_FAILED' as never, 'no channel'));
    await expect(
      createServerRunner(async () => session).start({ kind: 'server', serverId: 's1', path: '/app' }, ctx),
    ).rejects.toMatchObject({ status: 'sshFailed' });
    expect(session.close).toHaveBeenCalled();
  });
});
