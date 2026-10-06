import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { SshHop } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { listConfigHostsWith, resolveHopsWith } from '../src/config/resolve';
import type { SshSystem } from '../src/config/system';

let home: string;
let system: SshSystem;

const sshDir = () => path.join(home, '.ssh');
const writeConfig = (name: string, text: string) => {
  const file = path.join(sshDir(), name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const hop = (fields: Partial<SshHop>): SshHop => ({
  alias: null,
  host: null,
  port: null,
  user: null,
  auth: 'auto',
  keyFile: null,
  ...fields,
});
const resolve = (hops: SshHop[]) => resolveHopsWith(hops, { system });
const expectConfigError = async (promise: Promise<unknown>, message: RegExp) => {
  const error: unknown = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toMatchObject({ code: 'SSH_CONFIG_ERROR' });
  expect((error as Error).message).toMatch(message);
};

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'suite-ssh-config-'));
  mkdirSync(sshDir());
  system = {
    platform: 'linux',
    homeDir: home,
    localUser: 'alice',
    env: { SSH_AUTH_SOCK: '/tmp/agent.sock' },
    listPipes: () => [],
  };
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe('resolveHops', () => {
  it('fills defaults when there is no ssh config', async () => {
    const [resolved, ...rest] = await resolve([hop({ host: 'db.example.com' })]);
    expect(rest).toEqual([]);
    expect(resolved).toEqual({
      host: 'db.example.com',
      port: 22,
      user: 'alice',
      auth: 'auto',
      keyFiles: ['id_ed25519', 'id_ecdsa', 'id_rsa'].map((file) => path.join(home, '.ssh', file)),
      agent: '/tmp/agent.sock',
    });
  });

  it('applies HostName, User, Port and IdentityFile from a Host alias, expanding tokens', async () => {
    writeConfig(
      'config',
      [
        'Host prod',
        '  HostName %h.example.com',
        '  User deploy',
        '  Port 2222',
        '  IdentityFile ~/.ssh/prod_key',
        '  IdentityFile %d/keys/%u-%h',
      ].join('\n'),
    );
    const [resolved] = await resolve([hop({ alias: 'prod', auth: 'key' })]);
    expect(resolved).toMatchObject({
      host: 'prod.example.com',
      port: 2222,
      user: 'deploy',
      auth: 'key',
      keyFiles: [path.join(home, '.ssh/prod_key'), path.join(home, 'keys/alice-prod.example.com')],
    });
  });

  it('lets explicit hop fields override ssh config values', async () => {
    writeConfig('config', 'Host prod\n  HostName prod.example.com\n  User deploy\n  Port 2222\n');
    const [resolved] = await resolve([
      hop({ alias: 'prod', host: '10.0.0.5', user: 'root', port: 22, keyFile: '~/my_key' }),
    ]);
    expect(resolved).toMatchObject({ host: '10.0.0.5', port: 22, user: 'root' });
    expect(resolved?.keyFiles[0]).toBe(path.join(home, 'my_key'));
  });

  it('matches wildcards and keeps the first value obtained for each option', async () => {
    writeConfig(
      'config',
      [
        'Host web-?',
        '  User web',
        'Host *.internal !secret.internal',
        '  User internal',
        '  Port 2200',
        'Host *',
        '  User everyone',
        '  Port 2201',
        '  IdentityFile ~/.ssh/shared',
      ].join('\n'),
    );
    const [web, internal, secret] = await resolve([
      hop({ host: 'web-1' }),
      hop({ host: 'a.internal' }),
      hop({ host: 'secret.internal' }),
    ]);
    expect(web).toMatchObject({ user: 'web', port: 2201 });
    expect(internal).toMatchObject({ user: 'internal', port: 2200 });
    expect(secret).toMatchObject({ user: 'everyone', port: 2201 });
    expect(web?.keyFiles[0]).toBe(path.join(home, '.ssh/shared'));
  });

  it('treats ? as exactly one character', async () => {
    writeConfig('config', 'Host web-?\n  User web\n');
    const [resolved] = await resolve([hop({ host: 'web-' })]);
    expect(resolved?.user).toBe('alice');
  });

  it('reads Include files relative to ~/.ssh, with globs, in place', async () => {
    writeConfig('config.d/a.conf', 'Host from-a\n  HostName a.example.com\n');
    writeConfig('config.d/b.conf', 'Host from-b\n  HostName b.example.com\n  User bee\n');
    writeConfig('config', 'Include config.d/*.conf\nHost from-b\n  User ignored\n');
    const [a, b] = await resolve([hop({ alias: 'from-a' }), hop({ alias: 'from-b' })]);
    expect(a?.host).toBe('a.example.com');
    expect(b).toMatchObject({ host: 'b.example.com', user: 'bee' });
  });

  it('applies an Include inside a Host block only to that host', async () => {
    writeConfig('extra', 'User included\n');
    writeConfig('config', 'Host one\n  Include extra\nHost two\n  HostName two.example.com\n');
    const [one, two] = await resolve([hop({ alias: 'one' }), hop({ alias: 'two' })]);
    expect(one?.user).toBe('included');
    expect(two?.user).toBe('alice');
  });

  it('honours an explicit configPath', async () => {
    const custom = path.join(home, 'custom_config');
    writeFileSync(custom, 'Host x\n  HostName x.example.com\n');
    const [resolved] = await resolveHopsWith([hop({ alias: 'x' })], { configPath: custom, system });
    expect(resolved?.host).toBe('x.example.com');
  });

  it('expands ProxyJump chains in connection order', async () => {
    writeConfig(
      'config',
      [
        'Host target',
        '  HostName target.internal',
        '  ProxyJump jump2',
        'Host jump2',
        '  HostName j2.example.com',
        '  ProxyJump ops@jump1:2022',
        'Host jump1',
        '  HostName j1.example.com',
        '  User nobody',
      ].join('\n'),
    );
    const resolved = await resolve([hop({ alias: 'target', auth: 'password' })]);
    expect(resolved.map(({ host, port, user, auth }) => ({ host, port, user, auth }))).toEqual([
      { host: 'j1.example.com', port: 2022, user: 'ops', auth: 'auto' },
      { host: 'j2.example.com', port: 22, user: 'alice', auth: 'auto' },
      { host: 'target.internal', port: 22, user: 'alice', auth: 'password' },
    ]);
  });

  it('expands a comma-separated ProxyJump list and ssh:// URIs', async () => {
    writeConfig('config', 'Host target\n  ProxyJump a,ssh://bob@b:2200\n');
    const resolved = await resolve([hop({ alias: 'target' })]);
    expect(resolved.map(({ host, port, user }) => `${user}@${host}:${port}`)).toEqual([
      'alice@a:22',
      'bob@b:2200',
      'alice@target:22',
    ]);
  });

  it('ignores ProxyJump none and expands ProxyJump only for the first hop', async () => {
    writeConfig('config', 'Host direct\n  ProxyJump none\nHost second\n  ProxyJump elsewhere\n');
    const resolved = await resolve([hop({ alias: 'direct' }), hop({ alias: 'second' })]);
    expect(resolved.map(({ host }) => host)).toEqual(['direct', 'second']);
  });

  it('fails with SSH_CONFIG_ERROR on a ProxyJump loop', async () => {
    writeConfig('config', 'Host a\n  ProxyJump b\nHost b\n  ProxyJump a\n');
    await expectConfigError(resolve([hop({ alias: 'a' })]), /loop/i);
  });

  it('fails with SSH_CONFIG_ERROR when the chain is longer than 5 hops', async () => {
    writeConfig(
      'config',
      ['h1', 'h2', 'h3', 'h4', 'h5'].map((name, i) => `Host ${name}\n  ProxyJump h${i + 2}\n`).join(''),
    );
    await expectConfigError(resolve([hop({ alias: 'h1' })]), /5 hops/);
    // Exactly 5 is fine.
    writeConfig(
      'config',
      ['h1', 'h2', 'h3', 'h4'].map((name, i) => `Host ${name}\n  ProxyJump h${i + 2}\n`).join(''),
    );
    await expect(resolve([hop({ alias: 'h1' })])).resolves.toHaveLength(5);
  });

  it('rejects an empty hop list and a hop with neither alias nor host', async () => {
    await expect(resolve([])).rejects.toMatchObject({ code: 'SSH_CONFIG_ERROR' });
    await expect(resolve([hop({})])).rejects.toMatchObject({ code: 'SSH_CONFIG_ERROR' });
  });

  it('reports ProxyCommand only for a hop that needs it', async () => {
    writeConfig('config', 'Host proxied\n  ProxyCommand nc %h %p\nHost plain\n  User p\n');
    await expect(resolve([hop({ alias: 'plain' })])).resolves.toHaveLength(1);
    await expectConfigError(resolve([hop({ alias: 'proxied' })]), /ProxyCommand/);
  });

  it('reports Match exec only for a hop it could apply to, and never runs it', async () => {
    const marker = path.join(home, 'ran');
    writeConfig(
      'config',
      `Match host *.corp exec "touch ${marker}"\n  User corp\nMatch user bob\n  Port 2\n`,
    );
    await expect(resolve([hop({ host: 'db.example.com' })])).resolves.toHaveLength(1);
    await expectConfigError(resolve([hop({ host: 'db.corp' })]), /Match exec/);
    expect(existsSync(marker)).toBe(false);
  });

  it('supports Match host, originalhost, user and all', async () => {
    writeConfig(
      'config',
      [
        'Host short',
        '  HostName short.example.com',
        'Match originalhost short',
        '  Port 2001',
        'Match host short.example.com user alice',
        '  IdentityFile ~/.ssh/matched',
        'Match all',
        '  User fallback',
      ].join('\n'),
    );
    const [resolved] = await resolve([hop({ alias: 'short' })]);
    expect(resolved).toMatchObject({ host: 'short.example.com', port: 2001, user: 'fallback' });
    expect(resolved?.keyFiles[0]).toBe(path.join(home, '.ssh/matched'));
  });

  it('fails with SSH_CONFIG_ERROR on an Include loop', async () => {
    writeConfig('config', 'Include config\n');
    await expect(resolve([hop({ host: 'x' })])).rejects.toMatchObject({ code: 'SSH_CONFIG_ERROR' });
  });

  it('uses IdentityAgent from ssh config, and none disables the agent', async () => {
    writeConfig('config', 'Host a\n  IdentityAgent ~/agent.sock\nHost b\n  IdentityAgent none\n');
    const [a, b] = await resolve([hop({ alias: 'a' }), hop({ alias: 'b' })]);
    expect(a?.agent).toBe(path.join(home, 'agent.sock'));
    expect(b?.agent).toBeNull();
  });
});

describe('listConfigHosts', () => {
  it('returns concrete aliases with their resolved fields, skipping wildcards and negations', async () => {
    writeConfig('inc', 'Host included\n  HostName inc.example.com\n');
    writeConfig(
      'config',
      [
        'Include inc',
        'Host prod staging',
        '  HostName %h.example.com',
        '  User deploy',
        '  Port 2222',
        '  ProxyJump bastion',
        '  IdentityFile ~/.ssh/deploy',
        'Host *.internal !x web-?',
        '  User nobody',
        'Host bastion',
        '  ProxyCommand nc %h %p',
        'Host *',
        '  IdentityFile ~/.ssh/all',
      ].join('\n'),
    );
    const hosts = await listConfigHostsWith({ system });
    expect(hosts).toEqual([
      {
        alias: 'included',
        hostName: 'inc.example.com',
        user: null,
        port: null,
        proxyJump: null,
        identityFiles: [path.join(home, '.ssh/all')],
      },
      {
        alias: 'prod',
        hostName: 'prod.example.com',
        user: 'deploy',
        port: 2222,
        proxyJump: 'bastion',
        identityFiles: [path.join(home, '.ssh/deploy'), path.join(home, '.ssh/all')],
      },
      {
        alias: 'staging',
        hostName: 'staging.example.com',
        user: 'deploy',
        port: 2222,
        proxyJump: 'bastion',
        identityFiles: [path.join(home, '.ssh/deploy'), path.join(home, '.ssh/all')],
      },
      {
        alias: 'bastion',
        hostName: null,
        user: null,
        port: null,
        proxyJump: null,
        identityFiles: [path.join(home, '.ssh/all')],
      },
    ]);
  });

  it('returns nothing when there is no config file', async () => {
    await expect(listConfigHostsWith({ system })).resolves.toEqual([]);
  });
});
