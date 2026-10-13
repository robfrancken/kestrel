import { Client } from 'ssh2';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createAuthHandler, type AuthOptions } from '../src/auth/methods';
import type { ResolvedSshHop } from '../src/types';
import {
  answerTwoFactor,
  bastionA,
  bastionHostKeys,
  credentials,
  keyPath,
  startAgent,
  type TestAgent,
} from './helpers/env';

// Every authentication method against the real bastion-a sshd (spec 04 §2.2). The tunnel tests then run a query
// through the same methods; these isolate the auth handler.

interface Outcome {
  ok: boolean;
  tried: string[];
  getSecret: ReturnType<typeof vi.fn<AuthOptions['getSecret']>>;
  error?: Error;
}

async function login(hop: ResolvedSshHop, secrets: Partial<Record<'password' | 'passphrase', string>> = {}) {
  const getSecret = vi.fn<AuthOptions['getSecret']>((_hop, kind) => Promise.resolve(secrets[kind] ?? null));
  const auth = createAuthHandler({
    hop: 0,
    resolved: hop,
    getSecret,
    keyboardInteractive: answerTwoFactor,
    debug: () => undefined,
  });
  const client = new Client();
  const accepted = bastionHostKeys('bastion-a');
  return new Promise<Outcome>((resolve) => {
    client.once('ready', () => {
      client.end();
      resolve({ ok: true, tried: auth.tried(), getSecret });
    });
    client.once('error', (error) => {
      client.end();
      resolve({ ok: false, tried: auth.tried(), getSecret, error });
    });
    client.connect({
      host: hop.host,
      port: hop.port,
      username: hop.user,
      authHandler: auth.handler,
      readyTimeout: 30_000,
      hostVerifier: (key: Buffer) => accepted.includes(key.toString('base64')),
    });
  });
}

let agent: TestAgent | { unavailable: string } | null = null;
afterAll(() => {
  if (agent !== null && 'stop' in agent) agent.stop();
});

describe('authentication against bastion-a', () => {
  it('logs in with a password', async () => {
    const outcome = await login(bastionA({ auth: 'password', keyFiles: [] }), {
      password: credentials.sshPassword,
    });
    expect(outcome).toMatchObject({ ok: true, tried: ['password'] });
  });

  it('logs in with an ed25519 key', async () => {
    const outcome = await login(bastionA({ auth: 'key', keyFiles: [keyPath('id_ed25519')] }));
    expect(outcome.ok).toBe(true);
    expect(outcome.getSecret).not.toHaveBeenCalled();
  });

  it('logs in with an RSA key', async () => {
    await expect(login(bastionA({ auth: 'key', keyFiles: [keyPath('id_rsa')] }))).resolves.toMatchObject({
      ok: true,
    });
  });

  it('logs in with a passphrase-protected key, asking for the passphrase once', async () => {
    const outcome = await login(bastionA({ auth: 'key', keyFiles: [keyPath('id_ed25519_encrypted')] }), {
      passphrase: credentials.keyPassphrase,
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.getSecret.mock.calls).toEqual([[0, 'passphrase']]);
  });

  it('logs in with keyboard-interactive and two prompts (suite2fa)', async () => {
    const outcome = await login(
      bastionA({ user: credentials.twoFactorUser, auth: 'keyboardInteractive', keyFiles: [] }),
    );
    expect(outcome).toMatchObject({ ok: true, tried: ['keyboard-interactive'] });
  });

  it('auto with suite2fa skips methods the server refuses and reaches keyboard-interactive', async () => {
    const outcome = await login(
      bastionA({ user: credentials.twoFactorUser, auth: 'auto', keyFiles: [keyPath('id_ed25519')] }),
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.getSecret).not.toHaveBeenCalled();
  });

  it('fails with the methods tried when nothing works', async () => {
    const outcome = await login(bastionA({ auth: 'password', keyFiles: [] }), { password: 'wrong-password' });
    expect(outcome.ok).toBe(false);
    expect(outcome.tried).toEqual(['password']);
  });

  describe('with an ssh-agent', () => {
    agent = startAgent();
    const unavailable = 'unavailable' in agent ? agent.unavailable : null;

    it.skipIf(unavailable !== null)(
      `logs in through the agent${unavailable ? ` (skipped: ${unavailable})` : ''}`,
      async () => {
        const socket = (agent as TestAgent).socket;
        const outcome = await login(bastionA({ auth: 'agent', keyFiles: [], agent: socket }));
        expect(outcome).toMatchObject({ ok: true, tried: ['agent'] });
      },
    );

    it.skipIf(unavailable !== null)(
      'auto succeeds with only the agent and never asks for a password',
      async () => {
        const socket = (agent as TestAgent).socket;
        const outcome = await login(
          bastionA({ auth: 'auto', keyFiles: [keyPath('id_ed25519_encrypted')], agent: socket }),
          { password: credentials.sshPassword },
        );
        expect(outcome).toMatchObject({ ok: true, tried: ['agent'] });
        expect(outcome.getSecret).not.toHaveBeenCalled();
      },
    );
  });
});
