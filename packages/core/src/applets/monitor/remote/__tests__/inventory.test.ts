import type { SshSession } from '@suite/ssh';
import { describe, expect, it } from 'vitest';

import { osEcosystem } from '#core/applets/monitor/inventory/os';
import { INVENTORY_FILE_MAX_BYTES } from '#core/applets/monitor/inventory/types';
import {
  appName,
  INVENTORY_SCAN_MAX_BYTES,
  parseLockfileList,
  parseLockfileRead,
  parseOsPackages,
} from '../inventory';
import { createMonitorRemote } from '../remote';
import { inventoryScript, lockfileScript, MONITOR_HEADER } from '../script';
import { access, fixture, frame, framed, framedLines, MARKER } from './framing';

// Monitor applet design §4.6 step 1 and MON-17 (WP 16.10): the inventory's reads. The list (the OS's packages and the
// lockfiles at the top of each live release) and one read per lockfile, each from a named builder with its values
// quoted; only the fixed lockfile names, or a requirements file's checked again, ever go back to the Server.

const HOSTILE = "/var/www/x'; rm -rf / #";
const SHOP = { appPath: '/var/www/shop', livePath: '/var/www/shop/current' };
const LOCK = JSON.stringify({
  lockfileVersion: 3,
  packages: {
    'node_modules/axios': { version: '1.6.0', resolved: 'https://registry.npmjs.org/axios/-/a.tgz' },
  },
});

describe('the inventory’s scripts', () => {
  it('lists with dpkg or rpm, the fixed lockfile names and only plain live releases, every value quoted', () => {
    const script = inventoryScript(MARKER, {
      packages: 'dpkg',
      apps: [
        SHOP,
        { appPath: HOSTILE, livePath: `${HOSTILE}/current` },
        { appPath: '/srv/a', livePath: '/etc' },
      ],
    });
    expect(script.startsWith(MONITOR_HEADER)).toBe(true);
    expect(script).toContain("MON_PKG='dpkg'");
    expect(script).toContain("MON_INV_DIR=('/var/www/shop/current')");
    expect(script).toContain("'vendor/composer/installed.json' 'composer.lock' 'package-lock.json'");
    expect(script).not.toContain('rm -rf');
    expect(script).not.toContain("'/etc'");
    expect(script).not.toMatch(/'\.env'|'\.npmrc'|'auth\.json'/);
    expect(script.trimEnd().endsWith('mon_inventory')).toBe(true);
    expect(inventoryScript(MARKER, { packages: null, apps: [] })).toContain("MON_PKG=''");
  });

  it('reads one lockfile by a fixed name or a requirements file’s, and refuses any other', () => {
    expect(lockfileScript(MARKER, SHOP, 'composer.lock')).toContain(
      "MON_FILE='/var/www/shop/current/composer.lock'",
    );
    expect(lockfileScript(MARKER, SHOP, 'requirements-dev.txt')).toContain('requirements-dev.txt');
    expect(lockfileScript(MARKER, SHOP, 'composer.lock')).toContain(`MON_MAX=${INVENTORY_FILE_MAX_BYTES}`);
    for (const file of [
      '.env',
      'auth.json',
      '.npmrc',
      '../etc/passwd',
      'requirements/../../x.txt',
      "a'b.txt",
    ])
      expect(() => lockfileScript(MARKER, SHOP, file)).toThrow();
    expect(() => lockfileScript(MARKER, { appPath: HOSTILE, livePath: HOSTILE }, 'composer.lock')).toThrow();
    expect(() => lockfileScript(MARKER, { appPath: '/srv/a', livePath: '/etc' }, 'composer.lock')).toThrow();
  });
});

describe('the inventory’s parse', () => {
  it('reads the OS’s packages; a failed tool is unreadable, and a system OSV can’t name has none', () => {
    const ubuntu = osEcosystem({ id: 'ubuntu', version: '24.04' });
    const listed = framed([
      ...framedLines('pkg', fixture('ubuntu-24.04', 'dpkg-query.txt')),
      frame('pkg.exit', 0),
    ]);
    expect(parseOsPackages(listed, ubuntu)).toMatchObject({
      scope: 'os',
      format: 'dpkg',
      file: null,
      state: 'ok',
    });
    expect(parseOsPackages(listed, ubuntu)?.packages).toHaveLength(5);
    expect(parseOsPackages(framed([frame('pkg.exit', 127)]), ubuntu)).toMatchObject({
      state: 'unreadable',
      packages: [],
    });
    expect(parseOsPackages(listed, null)).toBeNull();
    // Without apt-cache's word on where each came from, every package is private (§4.15).
    expect(parseOsPackages(listed, ubuntu)?.packages.every((pkg) => pkg.privateSource)).toBe(true);
  });

  it('sends only the official archives’ packages, Ubuntu Pro’s included: a PPA’s or one installed by hand stays here', () => {
    const ARCHIVE = 'http://mirror.example.net/ubuntu noble-updates/main amd64 Packages';
    const ESM = 'https://esm.ubuntu.com/apps/ubuntu noble-apps-security/main amd64 Packages';
    const PPA = 'https://ppa.launchpadcontent.net/acme/tools/ubuntu noble/main amd64 Packages';
    const installed = (name: string, version: string, ...sources: string[]) => [
      `${name}:`,
      ` *** ${version} 500`,
      ...sources.map((source) => `        500 ${source}`),
      '        100 /var/lib/dpkg/status',
    ];
    const read = parseOsPackages(
      framed([
        ...framedLines('pkg', fixture('ubuntu-24.04', 'dpkg-query.txt')),
        frame('pkg.exit', 0),
        frame('rel', `${ARCHIVE}\tv=24.04,o=Ubuntu,a=noble-updates,n=noble,l=Ubuntu,c=main,b=amd64`),
        frame('rel', `${ESM}\tv=24.04,o=UbuntuESMApps,a=noble-apps-security,n=noble,c=main,b=amd64`),
        frame('rel', `${PPA}\tv=24.04,o=LP-PPA-acme-tools,a=noble,n=noble,c=main,b=amd64`),
        ...framedLines(
          'pol',
          [
            ...installed('adduser', '3.137ubuntu1', ARCHIVE),
            ...installed('libssl3t64', '3.0.13-0ubuntu3.4', ARCHIVE),
            // One of openssl's binaries from a PPA: the source package stays here.
            ...installed('openssl', '3.0.13-0ubuntu3.4', PPA),
            ...installed('libc6', '2.39-0ubuntu8.3', ARCHIVE),
            ...installed('libc-bin', '2.39-0ubuntu8.3', ARCHIVE),
            ...installed('python3-urllib3', '2.0.7-1ubuntu0.1+esm1', ESM),
            // Installed by hand: only dpkg's status lists it.
            'suite-dummy:',
            ' *** 1.0 100',
            '        100 /var/lib/dpkg/status',
          ].join('\n'),
        ),
      ]),
      osEcosystem({ id: 'ubuntu', version: '24.04' }),
    );
    expect(Object.fromEntries((read?.packages ?? []).map((pkg) => [pkg.name, pkg.privateSource]))).toEqual({
      adduser: false,
      glibc: false,
      openssl: true,
      'python-urllib3': false,
      'suite-dummy': true,
    });
  });

  it('lists the lockfiles to read per app: over 16 MiB too large, a name or app it didn’t ask about dropped', () => {
    const list = parseLockfileList(
      framed([
        frame('lock', 0, 'composer.lock', 'ok', 100),
        frame('lock', 0, 'vendor/composer/installed.json', 'ok', 200),
        frame('lock', 0, 'package-lock.json', 'ok', INVENTORY_FILE_MAX_BYTES + 1),
        frame('lock', 0, 'yarn.lock', 'unreadable', 0),
        frame('lock', 0, '.env', 'ok', 10),
        frame('lock', 1, 'requirements.txt', 'ok', 'x'),
        frame('lock', 2, 'Cargo.lock', 'ok', 10),
      ]),
      2,
    );
    expect(list.map(({ app, file, format, state }) => ({ app, file, format, state }))).toEqual([
      { app: 0, file: 'vendor/composer/installed.json', format: 'composerInstalled', state: 'ok' },
      { app: 0, file: 'package-lock.json', format: 'packageLock', state: 'tooLarge' },
      { app: 0, file: 'yarn.lock', format: 'yarnLock', state: 'unreadable' },
      { app: 1, file: 'requirements.txt', format: 'requirements', state: 'unreadable' },
    ]);
  });

  it('reads at most 64 MiB of lockfiles a scan: the ones after are too large too', () => {
    const big = INVENTORY_FILE_MAX_BYTES;
    const list = parseLockfileList(
      framed([0, 1, 2, 3, 4].map((app) => frame('lock', app, 'package-lock.json', 'ok', big))),
      5,
    );
    expect(list.map((found) => found.state)).toEqual(['ok', 'ok', 'ok', 'ok', 'tooLarge']);
    expect(INVENTORY_SCAN_MAX_BYTES).toBe(4 * big);
  });

  it('decodes a lockfile’s base64, and refuses one that isn’t, or that grew past the cap', () => {
    const lockfile = {
      app: 0,
      file: 'package-lock.json',
      format: 'packageLock',
      state: 'ok',
      bytes: 1,
    } as const;
    const read = parseLockfileRead(
      framed([frame('lockdata', 'ok', Buffer.from(LOCK).toString('base64'))]),
      lockfile,
    );
    expect(read).toMatchObject({ scope: 'frontend', file: 'package-lock.json', state: 'ok' });
    expect(read.packages.map((pkg) => pkg.name)).toEqual(['axios']);
    expect(parseLockfileRead(framed([frame('lockdata', 'unreadable')]), lockfile).state).toBe('unreadable');
    expect(parseLockfileRead(framed([frame('lockdata', 'ok', '<html>')]), lockfile).state).toBe('unreadable');
    const big = Buffer.alloc(INVENTORY_FILE_MAX_BYTES + 1).toString('base64');
    expect(parseLockfileRead(framed([frame('lockdata', 'ok', big)]), lockfile).state).toBe('tooLarge');
  });

  it('names an app by its folder, or its parent’s for a `current` release', () => {
    expect(appName('/var/www/shop')).toBe('shop');
    expect(appName('/var/www/shop/current')).toBe('shop');
  });
});

describe('the remote’s inventory', () => {
  it('lists, then reads each lockfile on its own, and parses them', async () => {
    const sent: string[] = [];
    const session: SshSession = {
      exec: (command) => {
        sent.push(command);
        const marker = /MON_MARKER=\W*([0-9a-f]{32})/.exec(command)?.[1] ?? '';
        // The script's last line calls its read; the library defines them all.
        const lines = /mon_lockfile\s*'?\s*$/.test(command)
          ? [frame('lockdata', 'ok', Buffer.from(LOCK).toString('base64'))]
          : [
              ...framedLines('pkg', fixture('ubuntu-24.04', 'dpkg-query.txt')),
              frame('pkg.exit', 0),
              frame('lock', 0, 'package-lock.json', 'ok', LOCK.length),
            ];
        return Promise.resolve({ stdout: lines.join('\n').replaceAll(MARKER, marker), stderr: '', code: 0 });
      },
      spawn: () => Promise.reject(new Error('no')),
      close: () => Promise.resolve(),
    };
    const read = await createMonitorRemote().inventory(session, { access: access('none'), apps: [SHOP] });
    expect(read.os).toMatchObject({ format: 'dpkg', state: 'ok' });
    expect(read.apps).toEqual([
      {
        app: 'shop',
        files: [
          expect.objectContaining({ file: 'package-lock.json', state: 'ok', packages: [expect.anything()] }),
        ],
      },
    ]);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toContain("'/var/www/shop/current/package-lock.json'");
    // Read as the login: the inventory never asks for root.
    expect(sent.join('\n')).not.toMatch(/\bsudo\s+-n\s+--\s+(?:dpkg|rpm|head|cat)/);
  });
});
