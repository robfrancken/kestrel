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
  const { target: _target, ...options } = tunnelOptions(hops, { host: 'unused', port: 0 });
  const session = await openSshSession(options);
  open.push(session);
  return session;
}

describe('exec sessions over the bastions', () => {
  it('runs a command on bastion-a with key authentication', async () => {
    const session = await sessionTo(bastionA());
    await expect(session.exec('echo ok')).resolves.toEqual({ stdout: 'ok\n', stderr: '', code: 0 });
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
