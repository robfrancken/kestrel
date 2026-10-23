import { brand } from '@suite/brand';
import type { Server, ServerChangeRequest, ServerProbe } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { AREAS } from '#core/applets/deploy/changes/areas';
import { php } from '#core/applets/deploy/changes/areas/php';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { managedName } from '#core/applets/deploy/changes/templates';

// PHP versions on a Server (deploy Phase 2 plan §3.4, D10, PR 10): installed with the Laravel extensions from the
// ondrej/php PPA on Ubuntu, removed only while no managed pool uses them, and the CLI default switched.

const exe = brand.executableName;
const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'staging' } as Server;
/** The programs a change set may run (review of #284). */
const PROGRAMS = /^(?:systemctl|update-alternatives)$/;

const ubuntu: ServerProbe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  uptimeSeconds: 100,
  load: [0, 0, 0],
  memory: { totalKb: 1, availableKb: 1 },
  disk: { totalKb: 1, freeKb: 1 },
  privilege: 'sudo',
  home: '/home/deploy',
  php: [{ version: '8.3', fpm: 'active', cliDefault: true }],
  services: [],
  tools: { nginx: null, supervisor: null, certbot: null, ufw: null },
  probedAt: '2026-10-24T09:00:00.000Z',
};
const debian: ServerProbe = { ...ubuntu, os: { id: 'debian', version: '12', pretty: 'Debian GNU/Linux 12' } };

const PACKAGES = (v: string) => [
  `php${v}-fpm`,
  ...[
    'cli',
    'mbstring',
    'xml',
    'curl',
    'zip',
    'mysql',
    'pgsql',
    'sqlite3',
    'bcmath',
    'intl',
    'gd',
    'redis',
  ].map((extension) => `php${v}-${extension}`),
];

const request = (
  action: 'install' | 'remove' | 'cliDefault',
  version = '8.4',
): Extract<ServerChangeRequest, { area: 'php' }> => ({ area: 'php', version, action });

const plan = (
  action: 'install' | 'remove' | 'cliDefault',
  version = '8.4',
  options: { probe?: ServerProbe; live?: Map<string, LiveFile> } = {},
) =>
  php.plan({
    request: request(action, version),
    server,
    probe: options.probe ?? ubuntu,
    privilege: 'sudo',
    environment: null,
    appUser: null,
    live: options.live ?? new Map(),
  });

const argvs = (operations: ReturnType<typeof plan>['operations']) =>
  operations.flatMap((op) => (op.kind === 'command' ? [op.argv] : []));

describe('the PHP area', () => {
  it('is the php area of the change-set engine; removing reads every managed pool', () => {
    expect(AREAS.php).toBe(php);
    expect(php.reads(request('install'), null)).toEqual({ paths: [], appUser: false });
    expect(php.reads(request('remove'), null)).toEqual({ paths: [], appUser: false, managed: true });
  });

  it('installs PHP-FPM and the Laravel extensions from the ondrej/php PPA, and starts it', () => {
    const planned = plan('install');
    expect(planned).toMatchObject({
      riskClass: 'provision',
      warnings: ['packagesStay'],
      serverReaches: ['ppa.launchpadcontent.net', 'api.launchpad.net', 'archive.ubuntu.com'],
    });
    expect(planned.operations[0]).toEqual({
      kind: 'packages',
      install: PACKAGES('8.4'),
      remove: [],
      sources: ['ppa:ondrej/php'],
    });
    expect(argvs(planned.operations)).toEqual([['systemctl', 'enable', '--now', 'php8.4-fpm']]);
  });

  it('installs from Debian’s own archive, where a PPA doesn’t apply', () => {
    const planned = plan('install', '8.2', { probe: debian });
    expect(planned.operations[0]).toMatchObject({ install: PACKAGES('8.2'), sources: [] });
    expect(planned.serverReaches).toEqual(['deb.debian.org']);
  });

  it('removes a version no managed pool uses, and refuses one a site’s pool still uses', () => {
    const pool = (v: string, path: string) =>
      new Map<string, LiveFile>([
        [`/etc/php/${v}/fpm/pool.d/${managedName(path)}.conf`, { kind: 'file', text: '[x]\n', hash: 'h' }],
      ]);
    const removed = plan('remove', '8.3', { live: pool('8.2', '/var/www/shop') });
    expect(removed).toMatchObject({ riskClass: 'destructive' });
    expect(removed.operations).toEqual([
      { kind: 'packages', install: [], remove: PACKAGES('8.3'), sources: [] },
    ]);
    expect(() => plan('remove', '8.3', { live: pool('8.3', '/var/www/blog') })).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'phpInUse' } }),
    );
    expect(managedName('/var/www/blog').startsWith(`${exe}-`)).toBe(true);
  });

  it('switches the CLI default to an installed version only', () => {
    const planned = plan('cliDefault', '8.3');
    expect(planned.riskClass).toBe('write');
    expect(argvs(planned.operations)).toEqual([['update-alternatives', '--set', 'php', '/usr/bin/php8.3']]);
    expect(() => plan('cliDefault', '8.4')).toThrow(
      expect.objectContaining({ data: { reason: 'toolMissing' } }),
    );
  });

  it('runs only allow-listed programs', () => {
    for (const action of ['install', 'remove', 'cliDefault'] as const)
      expect(argvs(plan(action, '8.3').operations).every((argv) => PROGRAMS.test(argv[0] ?? ''))).toBe(true);
  });

  it.each(['8.3;', '8', '8.3 && id', '8.3\n', '../8.3'])('refuses the version %j', (version) => {
    expect(() => plan('install', version)).toThrow(
      expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field: 'version' } }),
    );
  });
});
