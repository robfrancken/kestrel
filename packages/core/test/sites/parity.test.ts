import type { SshSession } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import { envKeys } from '#core/applets/sites/branches/env';
import { phpMatch, siteParity, type ParityDeps } from '#core/applets/sites/parity';
import type { EnvironmentTarget } from '#core/servers/environment-targets';
import type { Logger, OriginPort } from '#core/services';

// Parity with the server (sites Phase 3 plan §3.5, SITES-21; review focus 7): key names and whether each is set, PHP's
// version and the extensions that differ. A `.env` full of real secrets leaves no value in the answer, the log or an
// error: values are dropped as the file is read, and the server sends names only. Trouble is a problem, never a throw.

const SECRETS = ['sk_live_DISTINCT', 'hunter2-DISTINCT', 'multi-line-DISTINCT'];
const LOCAL_ENV = [
  'APP_NAME=shop',
  'APP_KEY=base64:sk_live_DISTINCT',
  'DB_PASSWORD="hunter2-DISTINCT"',
  'MAIL_PASSWORD=',
  'export ONLY_LOCAL=yes',
  'PRIVATE_KEY="-----BEGIN',
  'multi-line-DISTINCT',
  'NOT_A_KEY=still-the-value"',
  '# COMMENTED=sk_live_DISTINCT',
  '',
].join('\n');
const LOCAL_MODULES = '[PHP Modules]\nCore\nctype\nintl\nredis\n\n[Zend Modules]\nZend OPcache\n';
const SERVER_MODULES = '[PHP Modules]\nCore\nctype\nimagick\nintl\n\n[Zend Modules]\nZend OPcache\n';
const origin = { windowId: 'w1' } as unknown as OriginPort;

function setup(overrides: Partial<ParityDeps> = {}, target: Partial<EnvironmentTarget> | null = {}) {
  const commands: string[] = [];
  const logs: unknown[] = [];
  const logger: Logger = {
    debug: (...args) => void logs.push(args),
    info: (...args) => void logs.push(args),
    warn: (...args) => void logs.push(args),
    error: (...args) => void logs.push(args),
  };
  const session: SshSession = {
    exec: (command) => {
      commands.push(command);
      return Promise.resolve({ stdout: SERVER_MODULES, stderr: '', code: 0 });
    },
    spawn: () => Promise.reject(new Error('no')),
    close: () => Promise.resolve(),
  };
  const deps: ParityDeps = {
    site: () => ({ id: 'site-1', name: 'shop', rootPath: '/sites/shop' }),
    readEnv: () => Promise.resolve(LOCAL_ENV),
    localPhp: () => Promise.resolve({ binary: '/opt/php/bin/php', version: '8.4.3' }),
    modules: () => Promise.resolve(LOCAL_MODULES),
    servers: () => Promise.resolve([{ id: 'web-1', name: 'web-1' }]),
    target: () =>
      Promise.resolve(
        target === null
          ? null
          : {
              serverId: 'web-1',
              php: '8.3',
              envKeys: () =>
                Promise.resolve({
                  file: '/var/www/app/shared/.env',
                  exists: true,
                  keys: [
                    { name: 'APP_NAME', empty: false },
                    { name: 'APP_KEY', empty: false },
                    { name: 'MAIL_PASSWORD', empty: false },
                    { name: 'ONLY_SERVER', empty: true },
                  ],
                  truncated: false,
                }),
              ...target,
            },
      ),
    open: () => Promise.resolve(session),
    cliPhp: () => Promise.resolve('8.2'),
    logger,
    ...overrides,
  };
  const compare = () =>
    siteParity(deps).compare(
      { projectId: 'p1', environmentKey: 'production' },
      origin,
      new AbortController().signal,
    );
  return { compare, commands, logs };
}

describe('siteParity', () => {
  it('reports each key on either side, set, empty or missing, sorted by name, with PHP and the extensions that differ', async () => {
    const { compare, commands } = setup();

    const parity = await compare();

    expect(parity).toEqual({
      site: { id: 'site-1', name: 'shop' },
      server: { id: 'web-1', name: 'web-1' },
      env: [
        { key: 'APP_KEY', local: 'set', server: 'set' },
        { key: 'APP_NAME', local: 'set', server: 'set' },
        { key: 'DB_PASSWORD', local: 'set', server: 'missing' },
        { key: 'MAIL_PASSWORD', local: 'empty', server: 'set' },
        { key: 'ONLY_LOCAL', local: 'set', server: 'missing' },
        { key: 'ONLY_SERVER', local: 'missing', server: 'empty' },
        { key: 'PRIVATE_KEY', local: 'set', server: 'missing' },
      ],
      localEnv: 'present',
      serverEnv: 'present',
      truncated: false,
      php: { local: '8.4.3', server: '8.3', match: 'minor' },
      extensions: [
        { name: 'imagick', local: false, server: true },
        { name: 'redis', local: true, server: false },
      ],
      problems: [],
    });
    // Fixed text: the recipe's PHP line, checked against a pattern.
    expect(commands).toEqual(['/usr/bin/php8.3 -m']);
  });

  it('carries no value of either .env into the answer or the log, even when the server fails', async () => {
    for (const failing of [false, true]) {
      const { compare, logs } = setup(
        failing ? { open: () => Promise.reject(new Error('ssh: connect refused')) } : {},
      );

      const parity = await compare();

      const seen = JSON.stringify([parity, logs]);
      for (const secret of SECRETS) expect(seen).not.toContain(secret);
    }
  });

  it('gives noServer for an environment with no linked server, and compares the local side alone', async () => {
    const { compare, commands } = setup({ servers: () => Promise.resolve([]) }, null);

    const parity = await compare();

    expect(parity).toMatchObject({
      server: null,
      serverEnv: 'unknown',
      php: { local: '8.4.3', server: null, match: 'unknown' },
      extensions: [],
      problems: ['noServer'],
    });
    expect(parity.env.every((row) => row.server === 'unknown')).toBe(true);
    expect(commands).toEqual([]);
  });

  it('gives noDeployRecipe without deploy’s target, and still compares PHP through the server’s default', async () => {
    const { compare, commands } = setup({}, null);

    const parity = await compare();

    expect(parity).toMatchObject({
      server: { id: 'web-1', name: 'web-1' },
      serverEnv: 'unknown',
      php: { local: '8.4.3', server: '8.2', match: 'minor' },
      problems: ['noDeployRecipe'],
    });
    expect(parity.extensions).toEqual([
      { name: 'imagick', local: false, server: true },
      { name: 'redis', local: true, server: false },
    ]);
    expect(commands).toEqual(['/usr/bin/php8.2 -m']);
  });

  it('gives serverUnreachable when the session fails, with the recipe’s PHP still shown', async () => {
    const { compare } = setup({ open: () => Promise.reject(new Error('ssh: connect refused')) });

    const parity = await compare();

    expect(parity).toMatchObject({
      server: { id: 'web-1', name: 'web-1' },
      serverEnv: 'unknown',
      php: { local: '8.4.3', server: '8.3', match: 'minor' },
      extensions: [],
      problems: ['serverUnreachable'],
    });
  });

  it('gives noLocalSite without a site, every local key missing', async () => {
    const { compare } = setup({ site: () => null });

    const parity = await compare();

    expect(parity).toMatchObject({ site: null, localEnv: 'missing', problems: ['noLocalSite'] });
    expect(parity.php).toEqual({ local: null, server: '8.3', match: 'unknown' });
    expect(parity.env.every((row) => row.local === 'missing')).toBe(true);
  });

  it('runs plain `php -m` when the PHP line isn’t a version', async () => {
    const { compare, commands } = setup({}, { php: '8.3; touch /tmp/x' });

    await compare();

    expect(commands).toEqual(['php -m']);
  });
});

describe('phpMatch', () => {
  it.each([
    ['8.4.3', '8.3', 'minor'],
    ['8.3.1', '8.3.4', 'patch'],
    ['8.3.1', '8.3', 'same'],
    ['8.3.4', '8.3.4', 'same'],
    ['9.0.0', '8.3', 'major'],
    [null, '8.3', 'unknown'],
    ['8.3.1', null, 'unknown'],
  ] as const)('%s against %s is %s', (local, server, match) => {
    expect(phpMatch(local, server)).toBe(match);
  });
});

describe('the review of #360', () => {
  it('reads `KEY= # note` and `KEY=#x` as empty, as phpdotenv does, and gives up on a stray line', () => {
    expect(
      envKeys(['A= # note', 'B=#x', 'C=value # note', 'D="quoted # kept"', '# E=commented', ''].join('\n')),
    ).toEqual([
      { key: 'A', empty: true },
      { key: 'B', empty: true },
      { key: 'C', empty: false },
      { key: 'D', empty: false },
    ]);
    const pem = [
      'APP_NAME=shop',
      'PRIVATE_KEY=-----BEGIN RSA PRIVATE KEY-----',
      'MIIEowIBAAKCAQEA=',
      '-----END RSA PRIVATE KEY-----',
    ];
    expect(envKeys(pem.join('\n'))).toBeNull();
  });

  it('trusts no local key of a file with a stray line, and says it has no readable .env', async () => {
    const { compare } = setup({
      readEnv: () => Promise.resolve(`${LOCAL_ENV}\nbroken line hunter2-DISTINCT\n`),
    });

    const parity = await compare();

    expect(parity.localEnv).toBe('missing');
    expect(parity.env.every((row) => row.local === 'missing')).toBe(true);
    expect(JSON.stringify(parity)).not.toContain('DISTINCT');
  });

  it('still compares PHP and extensions when only the key read fails', async () => {
    const { compare } = setup(
      {},
      { envKeys: () => Promise.reject(Object.assign(new Error('read'), { code: 'TOOL_FAILED' })) },
    );

    const parity = await compare();

    expect(parity).toMatchObject({
      serverEnv: 'unknown',
      php: { server: '8.3', match: 'minor' },
      problems: [],
    });
    expect(parity.extensions.length).toBeGreaterThan(0);
  });

  it('keeps the server’s PHP only when it is a version line', async () => {
    const { compare } = setup({}, { php: '8.3; touch /tmp/x' });

    expect((await compare()).php).toEqual({ local: '8.4.3', server: null, match: 'unknown' });
  });

  it('never reads over a server the environment doesn’t link: such a target counts as none', async () => {
    let read = false;
    const { compare, commands } = setup(
      {},
      {
        serverId: 'web-9',
        envKeys: () => {
          read = true;
          return Promise.reject(new Error('never'));
        },
      },
    );

    const parity = await compare();

    expect(read).toBe(false);
    expect(parity).toMatchObject({ server: { id: 'web-1' }, problems: ['noDeployRecipe'] });
    expect(commands).toEqual(['/usr/bin/php8.2 -m']);
  });
});
