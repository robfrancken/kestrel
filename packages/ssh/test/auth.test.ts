import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { SshAuthMethod } from '@suite/contracts';
import type { AnyAuthMethod, AuthenticationType, KeyboardInteractiveAuthMethod, ParsedKey } from 'ssh2';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAuthHandler, type AuthOptions } from '../src/auth/methods';
import type { ResolvedSshHop } from '../src/types';
import { openSshKey, pemKey, rsaPpk } from './helpers/keys';

let dir: string;
const file = (name: string) => path.join(dir, name);
const PASSPHRASE = 'correct horse';

beforeAll(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'suite-ssh-auth-'));
  writeFileSync(file('ed25519'), openSshKey('ed25519'));
  writeFileSync(file('ed25519_enc'), openSshKey('ed25519', PASSPHRASE));
  writeFileSync(file('ecdsa'), openSshKey('ecdsa'));
  writeFileSync(file('rsa'), openSshKey('rsa'));
  writeFileSync(file('rsa_pem'), pemKey('rsa'));
  writeFileSync(file('rsa_pem_enc'), pemKey('rsa', PASSPHRASE));
  writeFileSync(file('ec_pem'), pemKey('ecdsa'));
  writeFileSync(file('rsa_ppk'), rsaPpk());
  writeFileSync(file('rsa_ppk_enc'), rsaPpk(PASSPHRASE));
  writeFileSync(file('garbage'), 'not a key');
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const resolved = (fields: Partial<ResolvedSshHop>): ResolvedSshHop => ({
  host: 'bastion.example.com',
  port: 22,
  user: 'suite',
  auth: 'auto',
  keyFiles: [],
  agent: null,
  ...fields,
});

interface Harness {
  options: AuthOptions;
  getSecret: ReturnType<typeof vi.fn<AuthOptions['getSecret']>>;
  keyboardInteractive: ReturnType<typeof vi.fn<AuthOptions['keyboardInteractive']>>;
  debug: string[];
}

function harness(
  hop: ResolvedSshHop,
  secrets: Partial<Record<'password' | 'passphrase', (string | null)[]>> = {},
) {
  const queues = { password: [...(secrets.password ?? [])], passphrase: [...(secrets.passphrase ?? [])] };
  const getSecret = vi.fn<AuthOptions['getSecret']>((_hop, kind) =>
    Promise.resolve(queues[kind].shift() ?? null),
  );
  const keyboardInteractive = vi.fn<AuthOptions['keyboardInteractive']>(() => Promise.resolve(['answer']));
  const debug: string[] = [];
  const options: AuthOptions = {
    hop: 2,
    resolved: hop,
    getSecret,
    keyboardInteractive,
    debug: (message) => debug.push(message),
  };
  return { options, getSecret, keyboardInteractive, debug } satisfies Harness;
}

/** Plays ssh2's side: asks the handler for the next method, as after each USERAUTH_FAILURE. */
function nextMethod(
  handler: ReturnType<typeof createAuthHandler>['handler'],
  authsLeft: AuthenticationType[] | null = null,
): Promise<AnyAuthMethod | false> {
  return new Promise((resolve) => {
    const returned = (
      handler as (
        left: AuthenticationType[] | null,
        partial: boolean | null,
        next: (m: unknown) => void,
      ) => unknown
    )(authsLeft, null, (method) => resolve(method as AnyAuthMethod | false));
    if (returned !== undefined) resolve(returned as AnyAuthMethod | false);
  });
}

async function allMethods(options: AuthOptions, authsLeft: AuthenticationType[] | null = null) {
  const auth = createAuthHandler(options);
  const methods: AnyAuthMethod[] = [];
  for (;;) {
    const method = await nextMethod(auth.handler, authsLeft);
    if (method === false) return { auth, methods };
    methods.push(method);
  }
}

const describeMethod = (method: AnyAuthMethod) =>
  method.type === 'publickey' ? `publickey:${(method.key as ParsedKey).type}` : method.type;

describe('auth method order', () => {
  it('auto tries agent, then each readable key file, then keyboard-interactive, then password', async () => {
    const h = harness(
      resolved({ agent: '/tmp/agent.sock', keyFiles: [file('ed25519'), file('missing'), file('rsa_pem')] }),
      { password: ['pw'] },
    );
    const auth = createAuthHandler(h.options);
    const seen: string[] = [];
    for (;;) {
      const method = await nextMethod(auth.handler);
      if (method === false) break;
      seen.push(describeMethod(method));
      expect(method.username).toBe('suite');
      if (method.type !== 'password') expect(h.getSecret).not.toHaveBeenCalledWith(2, 'password');
    }
    expect(seen).toEqual([
      'agent',
      'publickey:ssh-ed25519',
      'publickey:ssh-rsa',
      'keyboard-interactive',
      'password',
    ]);
    expect(h.getSecret).toHaveBeenCalledTimes(1);
    expect(h.getSecret).toHaveBeenCalledWith(2, 'password');
  });

  // Review of #320: an sshd guard's proof logs in as the deploy user with keys alone, and never tries another method.
  it('keysOnly tries the agent and the key files only: no keyboard-interactive, no password', async () => {
    const h = harness(
      { ...resolved({ agent: '/tmp/agent.sock', keyFiles: [file('ed25519')] }), keysOnly: true },
      { password: ['pw'] },
    );
    const auth = createAuthHandler(h.options);
    const seen: string[] = [];
    for (;;) {
      const method = await nextMethod(auth.handler);
      if (method === false) break;
      seen.push(describeMethod(method));
    }
    expect(seen).toEqual(['agent', 'publickey:ssh-ed25519']);
    expect(h.getSecret).not.toHaveBeenCalledWith(2, 'password');
  });

  it('passes the agent path to ssh2 and never asks for secrets when the agent is enough', async () => {
    const h = harness(resolved({ agent: '/tmp/agent.sock', keyFiles: [file('ed25519_enc')] }));
    const auth = createAuthHandler(h.options);
    const first = await nextMethod(auth.handler);
    expect(first).toMatchObject({ type: 'agent', agent: '/tmp/agent.sock', username: 'suite' });
    // ssh2 reports success here: the handler is not asked again.
    expect(h.getSecret).not.toHaveBeenCalled();
    expect(auth.tried()).toEqual(['agent']);
  });

  it('skips methods the server does not offer', async () => {
    const h = harness(resolved({ agent: '/tmp/agent.sock', keyFiles: [file('ed25519')] }), {
      password: ['pw'],
    });
    const { methods } = await allMethods(h.options, ['keyboard-interactive']);
    expect(methods.map((method) => method.type)).toEqual(['keyboard-interactive']);
    expect(h.getSecret).not.toHaveBeenCalled();
  });

  it.each<[SshAuthMethod, string[]]>([
    ['password', ['password']],
    ['keyboardInteractive', ['keyboard-interactive']],
    ['agent', ['agent']],
    ['key', ['publickey:ssh-ed25519']],
  ])('auth %s tries only that method', async (method, expected) => {
    const h = harness(resolved({ auth: method, agent: '/tmp/agent.sock', keyFiles: [file('ed25519')] }), {
      password: ['pw'],
    });
    const { methods } = await allMethods(h.options);
    expect(methods.map(describeMethod)).toEqual(expected);
  });

  it('skips a password the user declined to give', async () => {
    const h = harness(resolved({ auth: 'password' }), { password: [null] });
    const { methods, auth } = await allMethods(h.options);
    expect(methods).toEqual([]);
    expect(auth.failure()).toMatchObject({ code: 'SSH_AUTH_FAILED' });
  });
});

describe('private keys', () => {
  it.each([
    ['OpenSSH ed25519', 'ed25519', 'ssh-ed25519'],
    ['OpenSSH ECDSA', 'ecdsa', 'ecdsa-sha2-nistp256'],
    ['OpenSSH RSA', 'rsa', 'ssh-rsa'],
    ['PEM RSA', 'rsa_pem', 'ssh-rsa'],
    ['PEM ECDSA', 'ec_pem', 'ecdsa-sha2-nistp256'],
    ['PPK RSA', 'rsa_ppk', 'ssh-rsa'],
  ])('reads %s keys without asking for a passphrase', async (_label, name, type) => {
    const h = harness(resolved({ auth: 'key', keyFiles: [file(name)] }));
    const { methods } = await allMethods(h.options);
    expect(methods).toHaveLength(1);
    expect((methods[0] as { key: ParsedKey }).key.type).toBe(type);
    expect((methods[0] as { key: ParsedKey }).key.isPrivateKey()).toBe(true);
    expect(h.getSecret).not.toHaveBeenCalled();
  });

  it.each([
    ['OpenSSH', 'ed25519_enc'],
    ['PEM', 'rsa_pem_enc'],
    ['PPK', 'rsa_ppk_enc'],
  ])('asks for the passphrase of an encrypted %s key', async (_label, name) => {
    const h = harness(resolved({ auth: 'key', keyFiles: [file(name)] }), { passphrase: [PASSPHRASE] });
    const { methods } = await allMethods(h.options);
    expect(methods).toHaveLength(1);
    expect((methods[0] as { key: ParsedKey }).key.isPrivateKey()).toBe(true);
    expect(h.getSecret).toHaveBeenCalledTimes(1);
    expect(h.getSecret).toHaveBeenCalledWith(2, 'passphrase');
    // The handler hands ssh2 a parsed key, never the passphrase.
    expect(JSON.stringify(methods[0])).not.toContain(PASSPHRASE);
  });

  it('zeroes the passphrase buffer after use', async () => {
    const created: Buffer[] = [];
    const original = Buffer.from.bind(Buffer) as (value: string, encoding?: BufferEncoding) => Buffer;
    const spy = vi.spyOn(Buffer, 'from').mockImplementation(((value: string, encoding?: BufferEncoding) => {
      const buffer = original(value, encoding);
      if (value === PASSPHRASE) created.push(buffer);
      return buffer;
    }) as typeof Buffer.from);
    try {
      const h = harness(resolved({ auth: 'key', keyFiles: [file('ed25519_enc')] }), {
        passphrase: [PASSPHRASE],
      });
      const { methods } = await allMethods(h.options);
      expect(methods).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
    expect(created.length).toBeGreaterThan(0);
    for (const buffer of created) expect([...buffer].every((byte) => byte === 0)).toBe(true);
  });

  it('asks again once after a wrong passphrase', async () => {
    const h = harness(resolved({ auth: 'key', keyFiles: [file('ed25519_enc')] }), {
      passphrase: ['wrong', PASSPHRASE],
    });
    const { methods } = await allMethods(h.options);
    expect(methods).toHaveLength(1);
    expect(h.getSecret).toHaveBeenCalledTimes(2);
  });

  it('gives up on a key after two wrong passphrases and says so', async () => {
    const h = harness(resolved({ auth: 'key', keyFiles: [file('ed25519_enc')] }), {
      passphrase: ['wrong', 'still wrong', PASSPHRASE],
    });
    const { methods, auth } = await allMethods(h.options);
    expect(methods).toEqual([]);
    expect(h.getSecret).toHaveBeenCalledTimes(2);
    const failure = auth.failure();
    expect(failure.code).toBe('SSH_AUTH_FAILED');
    expect(failure.message).toMatch(/wrong passphrase/);
    expect(failure.message).not.toMatch(/still wrong/);
  });

  it('skips unreadable and invalid key files, noting the explicit ones', async () => {
    const h = harness(resolved({ auth: 'key', keyFiles: [file('garbage'), file('missing')] }));
    const { methods, auth } = await allMethods(h.options);
    expect(methods).toEqual([]);
    expect(auth.failure().message).toContain(file('garbage'));
  });
});

describe('keyboard-interactive', () => {
  it('relays every round to the callback and returns its answers', async () => {
    const h = harness(resolved({ auth: 'keyboardInteractive' }));
    h.keyboardInteractive.mockResolvedValueOnce(['pw']).mockResolvedValueOnce(['123456']);
    const [method] = (await allMethods(h.options)).methods as KeyboardInteractiveAuthMethod[];
    const answers: string[][] = [];
    await new Promise<void>((done) =>
      method?.prompt('PAM', 'Log in', '', [{ prompt: 'Password: ', echo: false }], (a) => {
        answers.push(a);
        done();
      }),
    );
    await new Promise<void>((done) =>
      method?.prompt('', '', '', [{ prompt: 'Verification code: ' }], (a) => {
        answers.push(a);
        done();
      }),
    );
    expect(answers).toEqual([['pw'], ['123456']]);
    expect(h.keyboardInteractive).toHaveBeenNthCalledWith(1, 2, {
      name: 'PAM',
      instructions: 'Log in',
      prompts: [{ prompt: 'Password: ', echo: false }],
    });
    expect(h.keyboardInteractive).toHaveBeenNthCalledWith(2, 2, {
      name: '',
      instructions: '',
      prompts: [{ prompt: 'Verification code: ', echo: false }],
    });
  });

  it('answers a cancelled prompt with nothing, which fails that method', async () => {
    const h = harness(resolved({ auth: 'keyboardInteractive' }));
    h.keyboardInteractive.mockResolvedValueOnce(null);
    const [method] = (await allMethods(h.options)).methods as KeyboardInteractiveAuthMethod[];
    const answers = await new Promise<string[]>((done) =>
      method?.prompt('', '', '', [{ prompt: 'Password: ', echo: false }], done),
    );
    expect(answers).toEqual([]);
  });
});

describe('SSH_AUTH_FAILED', () => {
  it('lists the methods tried, names the hop and holds no secret', async () => {
    const h = harness(resolved({ agent: '/tmp/agent.sock', keyFiles: [file('ed25519')] }), {
      password: ['hunter2'],
    });
    const { auth } = await allMethods(h.options);
    const failure = auth.failure();
    expect(failure.code).toBe('SSH_AUTH_FAILED');
    expect(failure.message).toContain('suite@bastion.example.com:22');
    expect(failure.message).toMatch(/hop 3/);
    expect(failure.message).toMatch(/agent.*publickey.*keyboard-interactive.*password/);
    expect(JSON.stringify(failure)).not.toContain('hunter2');
    expect(failure.data).toMatchObject({ hop: 2, methodsTried: auth.tried() });
  });

  it('says when no agent is available for auth agent', async () => {
    const h = harness(resolved({ auth: 'agent', agent: null }));
    const { methods, auth } = await allMethods(h.options);
    expect(methods).toEqual([]);
    expect(auth.failure().message).toMatch(/no SSH agent/i);
  });
});
