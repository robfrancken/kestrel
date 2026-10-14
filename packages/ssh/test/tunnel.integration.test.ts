import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { suiteError } from '@suite/contracts';
import { GENERATED_DIR } from '@suite/test-env';
import { afterAll, describe, expect, it } from 'vitest';

import { fingerprintSha256, openTunnel, type SshTunnel } from '../src';
import { resolveHopsWith } from '../src/config/resolve';
import type { ResolvedSshHop } from '../src/types';
import {
  bastionA,
  bastionB,
  bastionHostKeys,
  compose,
  credentials,
  keyPath,
  startAgent,
} from './helpers/env';
import { PG14, PG_PRIVATE, pgQuery, tunnelOptions } from './helpers/tunnel';

// openTunnel against the Docker topology (spec 04 §2.2): bastion-a on 127.0.0.1:22022, bastion-b behind it,
// pg-private only through both. The host-key swap restarts bastion-b, so it runs last and restores the old key.

const REPO_ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const open: SshTunnel[] = [];
afterAll(async () => {
  await Promise.all(open.map((tunnel) => tunnel.close()));
});

async function tunnelTo(...args: Parameters<typeof tunnelOptions>) {
  const options = tunnelOptions(...args);
  const tunnel = await openTunnel(options);
  open.push(tunnel);
  return { tunnel, options };
}

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a failure');
    },
    (error: unknown) => error as { code: string; message: string; data?: Record<string, unknown> },
  );

const refused = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect(port, '127.0.0.1');
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', () => resolve(true));
  });

describe('1-hop tunnels through bastion-a to pg14, per authentication method', () => {
  const agent = startAgent();
  afterAll(() => {
    if ('stop' in agent) agent.stop();
  });

  const methods: [string, ResolvedSshHop | null][] = [
    ['password', bastionA({ auth: 'password', keyFiles: [] })],
    ['ed25519 key', bastionA({ auth: 'key', keyFiles: [keyPath('id_ed25519')] })],
    ['RSA key', bastionA({ auth: 'key', keyFiles: [keyPath('id_rsa')] })],
    ['passphrase-protected key', bastionA({ auth: 'key', keyFiles: [keyPath('id_ed25519_encrypted')] })],
    [
      'keyboard-interactive (suite2fa)',
      bastionA({ user: credentials.twoFactorUser, auth: 'keyboardInteractive', keyFiles: [] }),
    ],
    ['agent', 'socket' in agent ? bastionA({ auth: 'agent', keyFiles: [], agent: agent.socket }) : null],
  ];

  it.each(methods)('works with %s', async (_label, hop) => {
    if (hop === null) return; // no ssh-agent on this machine (startAgent explains why)
    const { tunnel, options } = await tunnelTo([hop], PG14);
    expect(tunnel.localHost).toBe('127.0.0.1');
    expect(tunnel.state()).toBe('ready');
    const rows = await pgQuery<{ one: number }>(tunnel.localPort, 'select 1 as one');
    expect(rows).toEqual([{ one: 1 }]);
    expect(options.events.filter((event) => event.type !== 'debug').map((event) => event.type)).toEqual([
      'hopConnecting',
      'hopConnected',
      'ready',
    ]);
    await tunnel.close();
  });
});

describe('2-hop tunnels to pg-private', () => {
  it('works from explicit hops, verifying each hop with the right fingerprint', async () => {
    const { tunnel, options } = await tunnelTo([bastionA(), bastionB()], PG_PRIVATE);
    const rows = await pgQuery<{ name: string }>(
      tunnel.localPort,
      "select current_setting('server_version_num') as name",
    );
    expect(rows).toHaveLength(1);

    expect(options.verifyHostKey).toHaveBeenCalledTimes(2);
    options.verifyHostKey.mock.calls.forEach(([hop, key], index) => {
      expect(hop).toBe(index);
      const expected = index === 0 ? bastionA() : bastionB();
      expect(key.host).toBe(expected.host);
      expect(key.port).toBe(expected.port);
      expect(bastionHostKeys(index === 0 ? 'bastion-a' : 'bastion-b')).toContain(key.keyBase64);
      expect(key.fingerprintSha256).toBe(fingerprintSha256(key.keyBase64));
      expect(key.keyType).toMatch(/^(ssh-ed25519|rsa-sha2-512|rsa-sha2-256|ssh-rsa)$/);
    });

    const types = options.events.filter((event) => event.type !== 'debug');
    expect(types).toEqual([
      { type: 'hopConnecting', hop: 0 },
      { type: 'hopConnected', hop: 0, durationMs: expect.any(Number) as number },
      { type: 'hopConnecting', hop: 1 },
      { type: 'hopConnected', hop: 1, durationMs: expect.any(Number) as number },
      { type: 'ready', localPort: tunnel.localPort },
    ]);
    // One socket for the whole chain: hop 1's, from openSocket; hop 2 rides a channel through it.
    expect(options.openSocket).toHaveBeenCalledTimes(1);
    expect(options.openSocket).toHaveBeenCalledWith(
      { host: bastionA().host, port: bastionA().port },
      expect.any(AbortSignal),
    );
    await tunnel.close();
  });

  it('works from a generated ssh config using ProxyJump and Include', async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'suite-ssh-home-'));
    try {
      mkdirSync(path.join(home, '.ssh', 'suite.d'), { recursive: true });
      writeFileSync(path.join(home, '.ssh', 'config'), 'Include suite.d/*.conf\n');
      writeFileSync(
        path.join(home, '.ssh', 'suite.d', 'bastions.conf'),
        [
          'Host suite-a',
          '  HostName 127.0.0.1',
          '  Port 22022',
          `  User ${credentials.sshUser}`,
          `  IdentityFile ${keyPath('id_ed25519')}`,
          'Host suite-b',
          '  HostName bastion-b',
          `  User ${credentials.sshUser}`,
          '  ProxyJump suite-a',
          `  IdentityFile ${keyPath('id_rsa')}`,
          '',
        ].join('\n'),
      );
      const hops = await resolveHopsWith(
        [{ alias: 'suite-b', host: null, port: null, user: null, auth: 'key', keyFile: null }],
        {
          system: {
            platform: process.platform,
            homeDir: home,
            localUser: 'nobody',
            env: {},
            listPipes: () => [],
          },
        },
      );
      expect(hops.map(({ host, port }) => `${host}:${port}`)).toEqual(['127.0.0.1:22022', 'bastion-b:22']);
      const { tunnel } = await tunnelTo(hops, PG_PRIVATE);
      await expect(pgQuery(tunnel.localPort, 'select 1 as one')).resolves.toEqual([{ one: 1 }]);
      await tunnel.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('shares one SSH chain between many database sessions', async () => {
    const { tunnel, options } = await tunnelTo([bastionA(), bastionB()], PG_PRIVATE);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => pgQuery<{ n: number }>(tunnel.localPort, `select ${i} as n`)),
    );
    expect(results.map((rows) => rows[0]?.n)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(options.events.filter((event) => event.type === 'hopConnected')).toHaveLength(2);
    await tunnel.close();
  });
});

describe('host keys', () => {
  it('rejecting a host key aborts with SSH_HOST_KEY_UNKNOWN before any authentication', async () => {
    const options = tunnelOptions(
      [bastionA({ auth: 'auto', keyFiles: [keyPath('id_ed25519_encrypted')] })],
      PG14,
    );
    options.verifyHostKey.mockResolvedValue('reject');
    const error = await failure(openTunnel(options));
    expect(error.code).toBe('SSH_HOST_KEY_UNKNOWN');
    expect(error.message).toMatch(/hop 1/);
    expect(options.getSecret).not.toHaveBeenCalled();
    expect(options.keyboardInteractive).not.toHaveBeenCalled();
    expect(options.events.map((event) => event.type)).not.toContain('hopConnected');
  });

  it('rejecting the second hop stops before authenticating on it', async () => {
    const options = tunnelOptions([bastionA(), bastionB({ auth: 'password', keyFiles: [] })], PG_PRIVATE);
    options.verifyHostKey.mockImplementation((hop) => Promise.resolve(hop === 0 ? 'accept' : 'reject'));
    const error = await failure(openTunnel(options));
    expect(error.code).toBe('SSH_HOST_KEY_UNKNOWN');
    expect(error.message).toMatch(/hop 2/);
    expect(options.getSecret).not.toHaveBeenCalled();
  });

  it('passes on the error the core throws, such as SSH_HOST_KEY_MISMATCH', async () => {
    const options = tunnelOptions([bastionA()], PG14);
    options.verifyHostKey.mockRejectedValue(suiteError('SSH_HOST_KEY_MISMATCH', 'The host key changed'));
    const error = await failure(openTunnel(options));
    expect(error).toMatchObject({ code: 'SSH_HOST_KEY_MISMATCH', message: 'The host key changed' });
  });
});

describe('failures', () => {
  it('a hop that cannot be reached is SSH_CONNECT_FAILED naming the hop', async () => {
    const closed = await new Promise<number>((resolve) => {
      const server = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = server.address() as net.AddressInfo;
        server.close(() => resolve(port));
      });
    });
    const first = await failure(openTunnel(tunnelOptions([bastionA({ port: closed })], PG14)));
    expect(first.code).toBe('SSH_CONNECT_FAILED');
    expect(first.message).toContain(`hop 1 (suite@127.0.0.1:${closed})`);

    const second = await failure(
      openTunnel(tunnelOptions([bastionA(), bastionB({ host: 'no-such-bastion' })], PG14)),
    );
    expect(second.code).toBe('SSH_CONNECT_FAILED');
    expect(second.message).toContain('hop 2 (suite@no-such-bastion:22)');
  });

  it('a first hop the egress gate refuses is SSH_CONNECT_FAILED naming the hop, and keeps the refusal', async () => {
    const options = tunnelOptions([bastionA()], PG14);
    options.openSocket.mockRejectedValue(
      suiteError(
        'EGRESS_DENIED',
        'blocked a connection to 127.0.0.1:22022 that nothing you configured needs',
      ),
    );
    const error = await failure(openTunnel(options));
    expect(error).toMatchObject({ code: 'SSH_CONNECT_FAILED', data: { hop: 0, cause: 'EGRESS_DENIED' } });
    expect(error.message).toContain(`hop 1 (suite@${bastionA().host}:${bastionA().port})`);
    expect(options.verifyHostKey).not.toHaveBeenCalled();
  });

  it('wrong credentials are SSH_AUTH_FAILED listing the methods tried', async () => {
    const options = tunnelOptions([bastionA({ auth: 'password', keyFiles: [] })], PG14);
    options.getSecret.mockResolvedValue('wrong-password');
    const error = await failure(openTunnel(options));
    expect(error.code).toBe('SSH_AUTH_FAILED');
    expect(error.message).toMatch(/Tried: password/);
    expect(error.message).not.toContain('wrong-password');
  });

  it('forwarding to a closed port is SSH_TUNNEL_FAILED', async () => {
    const error = await failure(openTunnel(tunnelOptions([bastionA()], { host: 'pg14', port: 1 })));
    expect(error.code).toBe('SSH_TUNNEL_FAILED');
  });

  it('rejects an empty or too long hop list', async () => {
    await expect(openTunnel(tunnelOptions([], PG14))).rejects.toMatchObject({ code: 'SSH_CONFIG_ERROR' });
    const six = Array.from({ length: 6 }, () => bastionA());
    await expect(openTunnel(tunnelOptions(six, PG14))).rejects.toMatchObject({ code: 'SSH_CONFIG_ERROR' });
  });
});

describe('teardown', () => {
  it('close() stops the local port and emits closed once', async () => {
    const { tunnel, options } = await tunnelTo([bastionA()], PG14);
    const port = tunnel.localPort;
    await tunnel.close();
    await tunnel.close();
    expect(tunnel.state()).toBe('closed');
    expect(options.events.filter((event) => event.type === 'closed')).toHaveLength(1);
    await expect(refused(port)).resolves.toBe(true);
  });

  it('aborting the signal closes an open tunnel', async () => {
    const controller = new AbortController();
    const { tunnel, options } = await tunnelTo([bastionA()], PG14, { signal: controller.signal });
    controller.abort();
    await expect.poll(() => tunnel.state()).toBe('closed');
    await expect.poll(() => options.events.at(-1)?.type).toBe('closed');
    await expect(refused(tunnel.localPort)).resolves.toBe(true);
  });

  it('an aborted signal cancels a tunnel that is still connecting', async () => {
    const controller = new AbortController();
    const options = tunnelOptions([bastionA()], PG14, { signal: controller.signal });
    options.verifyHostKey.mockImplementation(() => {
      controller.abort();
      return new Promise(() => undefined);
    });
    await expect(openTunnel(options)).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

// Last: gives bastion-b new host keys, then puts the old ones back.
describe('a swapped host key', () => {
  const HOST_KEY_FILES = [
    'ssh_host_ed25519_key',
    'ssh_host_ed25519_key.pub',
    'ssh_host_rsa_key',
    'ssh_host_rsa_key.pub',
  ];
  const hostKeyDir = path.join(GENERATED_DIR, 'hostkeys', 'bastion-b');
  const backup = mkdtempSync(path.join(os.tmpdir(), 'suite-hostkeys-'));

  let swapped = false;

  afterAll(async () => {
    // Restore only what was really backed up: restoring an empty backup would leave bastion-b without host keys.
    const complete = swapped && HOST_KEY_FILES.every((name) => existsSync(path.join(backup, name)));
    if (complete) {
      for (const name of HOST_KEY_FILES) copyFileSync(path.join(backup, name), path.join(hostKeyDir, name));
    }
    rmSync(backup, { recursive: true, force: true });
    if (!swapped) return;
    compose(['restart', 'bastion-b']);
    // Wait until bastion-b serves the restored key again, so the next test run (or worktree) finds it ready.
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        const { tunnel } = await tunnelTo([bastionA(), bastionB()], PG_PRIVATE);
        await tunnel.close();
        return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      }
    }
  });

  it('reaches verifyHostKey with the new fingerprint', async () => {
    const before = tunnelOptions([bastionA(), bastionB()], PG_PRIVATE);
    await (await openTunnel(before)).close();
    const oldKey = before.verifyHostKey.mock.calls[1]?.[1];

    for (const name of HOST_KEY_FILES) copyFileSync(path.join(hostKeyDir, name), path.join(backup, name));
    swapped = true;
    execFileSync('pnpm', ['test:env:swap-host-key', 'bastion-b'], { cwd: REPO_ROOT, stdio: 'ignore' });

    // The core would now say "changed": reject, and look at what it was shown.
    const after = tunnelOptions([bastionA(), bastionB()], PG_PRIVATE);
    after.verifyHostKey.mockImplementation((hop) => Promise.resolve(hop === 0 ? 'accept' : 'reject'));
    await expect
      .poll(
        async () => {
          after.verifyHostKey.mockClear();
          const error = await failure(openTunnel(after));
          return error.code;
        },
        { timeout: 60_000, interval: 1_000 },
      )
      .toBe('SSH_HOST_KEY_UNKNOWN');
    const newKey = after.verifyHostKey.mock.calls[1]?.[1];
    expect(newKey?.fingerprintSha256).toBeDefined();
    expect(newKey?.fingerprintSha256).not.toBe(oldKey?.fingerprintSha256);
    expect(bastionHostKeys('bastion-b')).toContain(newKey?.keyBase64);
    expect(newKey?.fingerprintSha256).toBe(fingerprintSha256(newKey?.keyBase64 ?? ''));
  });
});
