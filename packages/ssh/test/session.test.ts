import { EventEmitter } from 'node:events';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SshSessionOptions } from '../src/types';

// openSshSession's exec with the SSH chain replaced by fakes; the Docker tests cover the real chain.

class FakeChannel extends EventEmitter {
  readonly stderr = new EventEmitter();
  signal = vi.fn();
  close = vi.fn(() => {
    this.emit('close');
  });
}

let channel: FakeChannel;
const exec = vi.fn((_command: string, callback: (error: Error | undefined, channel: FakeChannel) => void) => {
  callback(undefined, channel);
});
const end = vi.fn();
vi.mock('../src/tunnel/chain', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/tunnel/chain')>()),
  connectChain: () => Promise.resolve({ clients: [], last: { exec }, end, onDrop: () => undefined }),
}));

const { openSshSession } = await import('../src/session');

const options: SshSessionOptions = {
  hops: [{ host: 'h', port: 22, user: 'u', auth: 'password', keyFiles: [], agent: null }],
  keepaliveIntervalMs: 15_000,
  keepaliveCountMax: 3,
  readyTimeoutMs: 60_000,
  verifyHostKey: () => Promise.resolve('accept'),
  keyboardInteractive: () => Promise.resolve(null),
  getSecret: () => Promise.resolve(null),
};

describe('openSshSession', () => {
  beforeEach(() => {
    channel = new FakeChannel();
    exec.mockClear();
    end.mockClear();
  });

  it('runs a command and returns its output and exit code', async () => {
    const session = await openSshSession(options);
    const result = session.exec('echo ok');
    channel.emit('data', Buffer.from('ok\n'));
    channel.stderr.emit('data', Buffer.from('warn'));
    channel.emit('exit', 3);
    channel.emit('close');
    await expect(result).resolves.toEqual({ stdout: 'ok\n', stderr: 'warn', code: 3 });
    expect(exec).toHaveBeenCalledWith('echo ok', expect.any(Function));
  });

  it('reports a null code when the command was killed by a signal', async () => {
    const session = await openSshSession(options);
    const result = session.exec('sleep 9');
    channel.emit('exit', null, 'TERM');
    channel.emit('close');
    await expect(result).resolves.toEqual({ stdout: '', stderr: '', code: null });
  });

  it('cuts output beyond maxOutputBytes and says so on stderr', async () => {
    const session = await openSshSession(options);
    const result = session.exec('yes', { maxOutputBytes: 4 });
    channel.emit('data', Buffer.from('abc'));
    channel.emit('data', Buffer.from('defgh'));
    channel.emit('exit', 0);
    channel.emit('close');
    await expect(result).resolves.toEqual({ stdout: 'abcd', stderr: '\n[output truncated]', code: 0 });
  });

  it('kills the channel and rejects with CANCELLED when aborted', async () => {
    const session = await openSshSession(options);
    const controller = new AbortController();
    const result = session.exec('sleep 9', { signal: controller.signal });
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(channel.signal).toHaveBeenCalledWith('KILL');
    expect(channel.close).toHaveBeenCalled();
  });

  it('rejects at once when the signal is already aborted', async () => {
    const session = await openSshSession(options);
    const controller = new AbortController();
    controller.abort();
    await expect(session.exec('true', { signal: controller.signal })).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(exec).not.toHaveBeenCalled();
  });

  it('closes the chain once, and refuses to run after close', async () => {
    const session = await openSshSession(options);
    await session.close();
    await session.close();
    expect(end).toHaveBeenCalledTimes(1);
    await expect(session.exec('true')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('refuses an empty hop list', async () => {
    await expect(openSshSession({ ...options, hops: [] })).rejects.toMatchObject({
      code: 'SSH_CONFIG_ERROR',
    });
  });
});
