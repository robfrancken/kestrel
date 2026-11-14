import { afterAll, describe, expect, it } from 'vitest';

import { openSshSession, type SshSession } from '../src';
import { bastionA, bastionB } from './helpers/env';
import { tunnelOptions } from './helpers/tunnel';

// openSshSession against the Docker topology: bastion-a on 127.0.0.1:22022, bastion-b only reachable through it.

const open: SshSession[] = [];
afterAll(async () => {
  await Promise.all(open.map((session) => session.close()));
});

async function sessionTo(...hops: Parameters<typeof tunnelOptions>[0]) {
  // A session ignores the tunnel's target.
  const session = await openSshSession(tunnelOptions(hops, { host: 'unused', port: 0 }));
  open.push(session);
  return session;
}

describe('exec sessions over the bastions', () => {
  it('runs a command on bastion-a with key authentication', async () => {
    const session = await sessionTo(bastionA());
    await expect(session.exec('echo ok')).resolves.toEqual({
      stdout: 'ok\n',
      stderr: '',
      code: 0,
      truncated: false,
    });
  });

  it('runs a command on bastion-b through bastion-a', async () => {
    const session = await sessionTo(bastionA(), bastionB());
    const result = await session.exec('hostname; exit 3');
    expect(result.code).toBe(3);
    expect(result.stdout.trim()).not.toBe('');
  });

  it('cancels a running command', async () => {
    const session = await sessionTo(bastionA());
    const controller = new AbortController();
    const running = session.exec('sleep 30', { signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
    await expect(session.exec('true')).resolves.toMatchObject({ code: 0 });
  });
});

describe('streaming commands over the bastions', () => {
  const read = async (stream: NodeJS.ReadableStream): Promise<string> => {
    let text = '';
    for await (const chunk of stream) text += String(chunk);
    return text;
  };

  it('echoes stdin back through cat on bastion-a', async () => {
    const session = await sessionTo(bastionA());
    const child = await session.spawn('cat');
    const stdout = read(child.stdout);
    child.stdin.end('hello over ssh\n');
    await expect(stdout).resolves.toBe('hello over ssh\n');
    await expect(child.exited).resolves.toEqual({ code: 0, signal: null });
  });

  it('kills a running command when aborted, and the session still works', async () => {
    const session = await sessionTo(bastionA());
    const controller = new AbortController();
    const child = await session.spawn('sleep 30', { signal: controller.signal });
    setTimeout(() => controller.abort(), 200);
    const { code } = await child.exited;
    expect(code).not.toBe(0);
    await expect(session.exec('true')).resolves.toMatchObject({ code: 0 });
  });
});
