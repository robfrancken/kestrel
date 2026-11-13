import { spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import {
  accessScript,
  cycleScript,
  discoverScript,
  updatesScript,
} from '#core/applets/monitor/remote/script';
import type { AccessRead } from '#core/applets/monitor/remote/types';

// Monitor applet design §4.4 (WP 16.3): every read script parses as bash (`bash -n`; the system's bash, 3.2 on
// macOS, parses what the Servers' 5.x runs). The scripts themselves run against the test environment
// (test/integration/monitor-remote.integration.test.ts).

const MARKER = '0123456789abcdef0123456789abcdef';
const access: AccessRead = {
  probe: {
    os: null,
    supported: false,
    uptimeSeconds: 0,
    load: [0, 0, 0],
    memory: { totalKb: 0, availableKb: 0 },
    disk: { totalKb: 0, freeKb: 0 },
    privilege: 'sudo',
    home: '/home/deploy',
    php: [],
    services: [],
    tools: { nginx: null, supervisor: null, certbot: null, ufw: null },
    probedAt: '2026-11-14T00:00:00.000Z',
  },
  login: 'deploy',
  privilege: 'sudo',
  groups: { adm: false, systemdJournal: false },
  tools: { journalctl: true, docker: true, supervisorctl: true, needrestart: true, livepatch: true },
  family: 'apt',
  dnf5: false,
  protectedHardlinks: true,
};

const parses = (script: string): boolean => spawnSync('bash', ['-n'], { input: script }).status === 0;

describe('the monitor read scripts', () => {
  it('parse as bash', () => {
    for (const script of [
      accessScript(MARKER),
      cycleScript(MARKER, {
        access,
        budgetBytes: 1024 * 1024,
        pinned: ['nginx.service'],
        sources: [
          {
            id: 'nginx',
            origin: 'file',
            kind: 'nginxAccess',
            path: '/var/log/nginx/shop.access.log',
            root: true,
            envFile: null,
            offset: 0,
            inode: '1',
            safe: true,
          },
          {
            id: 'journal',
            origin: 'journal',
            kind: 'journal',
            kernel: false,
            cursor: 's=1',
            units: 'nginx.service',
          },
          { id: 'docker:redis', origin: 'docker', kind: 'docker', container: 'redis', since: 1 },
        ],
      }),
      updatesScript(MARKER, 'apt', access),
      updatesScript(MARKER, 'dnf', { ...access, family: 'dnf', dnf5: true }),
      discoverScript(MARKER, [{ path: '/var/www/shop', livePath: '/var/www/shop/current', envFile: null }]),
    ])
      expect(parses(script)).toBe(true);
  });
});
