import { EventEmitter } from 'node:events';
import { Duplex, PassThrough } from 'node:stream';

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

/** A channel with real streams, as ssh2's ClientChannel is a Duplex (stdin / stdout) with a stderr Readable. */
class FakeStreamChannel extends Duplex {
  readonly stderr = new PassThrough();
  readonly written: string[] = [];
  ended = false;
  signal = vi.fn();
  close = vi.fn(() => {
    this.emit('close');
  });

  override _read(): void {}

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void): void {
    this.written.push(chunk.toString('utf8'));
    done();
  }

  override _final(done: () => void): void {
    this.ended = true;
    done();
  }
}

let channel: FakeChannel | FakeStreamChannel;
let openError: Error | undefined;
const exec = vi.fn((_command: string, callback: (error: Error | undefined, channel: unknown) => void) => {
  callback(openError, channel);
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
  // The chain is a fake here: it never opens a socket.
  openSocket: () => Promise.reject(new Error('not used')),
};

describe('openSshSession', () => {
  beforeEach(() => {
    channel = new FakeChannel();
    openError = undefined;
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
    await expect(result).resolves.toEqual({ stdout: 'ok\n', stderr: 'warn', code: 3, truncated: false });
    expect(exec).toHaveBeenCalledWith('echo ok', expect.any(Function));
  });

  it('reports a null code when the command was killed by a signal', async () => {
    const session = await openSshSession(options);
    const result = session.exec('sleep 9');
    channel.emit('exit', null, 'TERM');
    channel.emit('close');
    await expect(result).resolves.toEqual({ stdout: '', stderr: '', code: null, truncated: false });
  });

  it('cuts stdout beyond maxOutputBytes, flags it truncated and says so on stderr', async () => {
    const session = await openSshSession(options);
    const result = session.exec('yes', { maxOutputBytes: 4 });
    channel.emit('data', Buffer.from('abc'));
    channel.emit('data', Buffer.from('defgh'));
    channel.emit('exit', 0);
    channel.emit('close');
    await expect(result).resolves.toEqual({
      stdout: 'abcd',
      stderr: '\n[output truncated]',
      code: 0,
      truncated: true,
    });
  });

  it('flags only a cut stdout: output that fits exactly, or a cut stderr, leaves it false', async () => {
    const session = await openSshSession(options);
    const fits = session.exec('printf abcd', { maxOutputBytes: 4 });
    channel.emit('data', Buffer.from('abcd'));
    channel.emit('exit', 0);
    channel.emit('close');
    await expect(fits).resolves.toMatchObject({ stdout: 'abcd', stderr: '', truncated: false });

    channel = new FakeChannel();
    const noisy = session.exec('noisy', { maxOutputBytes: 4 });
    channel.emit('data', Buffer.from('ok\n'));
    channel.stderr.emit('data', Buffer.from('warning: much'));
    channel.emit('exit', 0);
    channel.emit('close');
    await expect(noisy).resolves.toEqual({
      stdout: 'ok\n',
      stderr: 'warn\n[output truncated]',
      code: 0,
      truncated: false,
    });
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

const read = async (stream: NodeJS.ReadableStream): Promise<string> => {
  let text = '';
  for await (const chunk of stream) text += String(chunk);
  return text;
};

describe('SshSession.spawn', () => {
  let fake: FakeStreamChannel;
  beforeEach(() => {
    fake = new FakeStreamChannel();
    channel = fake;
    openError = undefined;
    exec.mockClear();
  });

  it('streams stdin to the command and both outputs back, then reports the exit', async () => {
    const session = await openSshSession(options);
    const child = await session.spawn('php');
    expect(exec).toHaveBeenCalledWith('php', expect.any(Function));
    child.stdin.end('<?php echo 1;');
    await new Promise((resolve) => setImmediate(resolve));
    expect(fake.written.join('')).toBe('<?php echo 1;');
    expect(fake.ended).toBe(true);
    const stdout = read(child.stdout);
    const stderr = read(child.stderr);
    fake.push('out');
    fake.stderr.write('err');
    fake.emit('exit', 0);
    fake.push(null);
    fake.stderr.end();
    await expect(stdout).resolves.toBe('out');
    await expect(stderr).resolves.toBe('err');
    fake.emit('close');
    await expect(child.exited).resolves.toEqual({ code: 0, signal: null });
  });

  it('reports the signal of a killed command', async () => {
    const session = await openSshSession(options);
    const child = await session.spawn('sleep 9');
    fake.emit('exit', null, 'KILL');
    fake.emit('close');
    await expect(child.exited).resolves.toEqual({ code: null, signal: 'KILL' });
  });

  it('kills the channel when the signal aborts', async () => {
    const session = await openSshSession(options);
    const controller = new AbortController();
    const child = await session.spawn('sleep 9', { signal: controller.signal });
    controller.abort();
    expect(fake.signal).toHaveBeenCalledWith('KILL');
    expect(fake.close).toHaveBeenCalledTimes(1);
    // Unread output must not hold the channel open.
    expect(child.stdout.readableFlowing).toBe(true);
    expect(child.stderr.readableFlowing).toBe(true);
    await expect(child.exited).resolves.toEqual({ code: null, signal: null });
  });

  it('kills once, however often kill() is called', async () => {
    const session = await openSshSession(options);
    const controller = new AbortController();
    const child = await session.spawn('sleep 9', { signal: controller.signal });
    child.kill();
    child.kill();
    controller.abort();
    expect(fake.signal).toHaveBeenCalledTimes(1);
    expect(fake.close).toHaveBeenCalledTimes(1);
  });

  it('does not signal a command that already finished', async () => {
    const session = await openSshSession(options);
    const child = await session.spawn('true');
    fake.emit('exit', 0);
    fake.emit('close');
    await child.exited;
    child.kill();
    expect(fake.signal).not.toHaveBeenCalled();
    expect(fake.close).not.toHaveBeenCalled();
  });

  it('rejects at once when the signal is already aborted', async () => {
    const session = await openSshSession(options);
    const controller = new AbortController();
    controller.abort();
    await expect(session.spawn('true', { signal: controller.signal })).rejects.toMatchObject({
      code: 'CANCELLED',
    });
    expect(exec).not.toHaveBeenCalled();
  });

  it('refuses to spawn after close', async () => {
    const session = await openSshSession(options);
    await session.close();
    await expect(session.spawn('true')).rejects.toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('reports a channel that could not open as SSH_CONNECT_FAILED', async () => {
    openError = new Error('open failed: administratively prohibited');
    const session = await openSshSession(options);
    await expect(session.spawn('true')).rejects.toMatchObject({
      code: 'SSH_CONNECT_FAILED',
      message: expect.stringContaining('administratively prohibited') as string,
    });
  });
});
