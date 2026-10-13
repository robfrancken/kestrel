import { PassThrough } from 'node:stream';

import { suiteError } from '@suite/contracts';
import type { SshProcess, SshSession } from '@suite/ssh';
import { describe, expect, it, vi } from 'vitest';

import { createServerRunner, remoteKill, serverCommand } from '../../src/applets/code/runners/server';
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
  const kill = vi.fn(() => finish({ code: null, signal: 'KILL' }));
  const remote: SshProcess = {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exited: new Promise((resolve) => (finish = resolve)),
    kill,
  };
  const session = {
    exec: vi.fn(),
    spawn: vi.fn(() => Promise.resolve(remote)),
    close: vi.fn(() => Promise.resolve()),
  } satisfies SshSession;
  return { session, remote, kill, finish: (code: number) => finish({ code, signal: null }) };
}

describe('serverCommand', () => {
  it('quotes the path, reports the pid and uses timeout past the core timer when the server has it', () => {
    expect(serverCommand("/var/www/it's", ['php', '-d', 'display_errors=stderr'], 30, 'ab12')).toBe(
      "cd -- '/var/www/it'\\''s' && echo \"ab12:$$\" >&2 && if command -v timeout >/dev/null 2>&1; " +
        "then exec timeout --signal=KILL 35 'php' '-d' 'display_errors=stderr'; " +
        "else exec 'php' '-d' 'display_errors=stderr'; fi",
    );
  });

  it('refuses a pid token that is not hex', () => {
    expect(() => serverCommand('/app', ['php'], 30, '$(id)')).toThrow();
  });
});

describe('server runner', () => {
  it('opens a session, spawns the command and closes the session when it exits', async () => {
    const { session, finish } = fakeSession();
    const open = vi.fn(() => Promise.resolve(session));
    const process = await createServerRunner(open).start(
      { kind: 'server', serverId: 's1', path: '/app' },
      ctx,
    );
    expect(open).toHaveBeenCalledWith('s1', ctx.origin, ctx.signal);
    expect(session.spawn).toHaveBeenCalledWith(
      serverCommand('/app', ['php', '-d', 'display_errors=stderr'], 30, 'ab'),
    );
    finish(0);
    expect(await process.exited).toEqual({ code: 0, signal: null });
    await vi.waitFor(() => expect(session.close).toHaveBeenCalled());
  });

  it('hides the pid report from stderr, kills that process group, then the channel and the session', async () => {
    const { session, remote, kill } = fakeSession();
    session.exec.mockResolvedValue({ stdout: '', stderr: '', code: 0 });
    const process = await createServerRunner(() => Promise.resolve(session)).start(
      { kind: 'server', serverId: 's1', path: '/app' },
      ctx,
    );
    let stderr = '';
    process.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    (remote.stderr as PassThrough).write('ab:4242\nwarn');
    await vi.waitFor(() => expect(stderr).toBe('warn'));
    await Promise.all([process.kill(), process.kill()]);
    expect(session.exec).toHaveBeenCalledWith(remoteKill(4242));
    expect(kill).toHaveBeenCalledTimes(1);
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it('keeps a first stderr line that is not the pid report', async () => {
    const { session, finish } = fakeSession();
    const process = await createServerRunner(() => Promise.resolve(session)).start(
      { kind: 'server', serverId: 's1', path: '/app' },
      ctx,
    );
    let stderr = '';
    process.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const remote = (await session.spawn.mock.results[0]?.value) as SshProcess;
    (remote.stderr as PassThrough).end('cd: /app: No such file\n');
    finish(1);
    await vi.waitFor(() => expect(stderr).toBe('cd: /app: No such file\n'));
  });

  it('turns a connection error into sshFailed with its code, never a secret', async () => {
    const open = vi.fn(() =>
      Promise.reject(suiteError('SSH_AUTH_FAILED', 'Authentication failed for deploy@web-1')),
    );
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
      createServerRunner(() => Promise.resolve(session)).start(
        { kind: 'server', serverId: 's1', path: '/app' },
        ctx,
      ),
    ).rejects.toMatchObject({ status: 'sshFailed' });
    expect(session.close).toHaveBeenCalled();
  });
});
