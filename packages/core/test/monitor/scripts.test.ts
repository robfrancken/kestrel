import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { planCycle } from '#core/applets/monitor/remote/plan';
import {
  accessScript,
  checkScript,
  cycleScript,
  discoverScript,
  inventoryScript,
  lockfileScript,
  updatesScript,
  watcherScript,
} from '#core/applets/monitor/remote/script';
import type { AccessRead } from '#core/applets/monitor/seams';

// Monitor applet design §4.4 (WP 16.3; the inventory's, WP 16.10): every read script parses as bash (`bash -n`; the system's bash, 3.2 on
// macOS, parses what the Servers' 5.x runs). The scripts themselves run against the test environment
// (test/integration/monitor-remote.integration.test.ts).

const MARKER = '0123456789abcdef0123456789abcdef';
const access: AccessRead = {
  login: 'deploy',
  privilege: 'sudo',
  groups: { adm: false, systemdJournal: false },
  gaps: [],
  helper: null,
  appUser: false,
  family: 'apt',
  os: null,
  tools: { journalctl: true, docker: true, supervisorctl: true, needrestart: true },
};
const source = (
  id: string,
  origin: 'file' | 'journal' | 'docker',
  locator: string,
  root = false,
  cursor: unknown = null,
) => ({
  source: {
    id,
    origin,
    locator,
    root,
    kind: origin === 'file' ? ('nginxAccess' as const) : ('journal' as const),
  },
  cursor,
});

const SHOP = { appPath: '/var/www/shop', livePath: '/var/www/shop/current' };
const parses = (script: string): boolean => spawnSync('bash', ['-n'], { input: script }).status === 0;

describe('the monitor read scripts', () => {
  it('parse as bash', () => {
    const plan = planCycle([
      source('nginx', 'file', '/var/log/nginx/shop.access.log', true, { offset: 1, inode: '2' }),
      source('journal:nginx.service', 'journal', 'nginx.service'),
      source('journal:kernel', 'journal', 'kernel'),
      source('docker:redis', 'docker', 'redis'),
    ]);
    for (const script of [
      accessScript(MARKER),
      cycleScript(MARKER, { plan, access, budgetBytes: 1024 * 1024 }),
      updatesScript(MARKER, 'apt', 'sudo', true),
      updatesScript(MARKER, 'dnf', null, false),
      discoverScript(MARKER, [{ path: '/var/www/shop', livePath: '/var/www/shop/current', envFile: null }]),
      checkScript(MARKER, ['/var/log/nginx/shop.access.log']),
      inventoryScript(MARKER, { packages: 'rpm', apps: [SHOP] }),
      watcherScript(MARKER, 1_800_000_000),
      // WP 16.14: through the read helper.
      cycleScript(MARKER, {
        plan,
        access: {
          ...access,
          privilege: 'none',
          helper: { sources: [{ id: 'nginx', path: '/var/log/nginx/shop.access.log' }] },
        },
        budgetBytes: 1024 * 1024,
      }),
      updatesScript(MARKER, 'apt', 'helper', true),
      checkScript(MARKER, ['/var/log/nginx/shop.access.log'], { sources: [] }),
      lockfileScript(MARKER, SHOP, 'requirements.txt'),
    ])
      expect(parses(script)).toBe(true);
  });
});
