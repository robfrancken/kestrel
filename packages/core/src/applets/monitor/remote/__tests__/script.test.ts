import { describe, expect, it } from 'vitest';

import { LOG_STAT_FORMAT } from '#core/servers/logs/shapes';
import {
  accessScript,
  cycleScript,
  discoverScript,
  isUsableFile,
  MONITOR_HEADER,
  updatesScript,
} from '../script';
import type { SourceCursor } from '../types';
import {
  checkArgv,
  CONTAINER_PATTERN,
  CURSOR_PATTERN,
  DOCKER_ARGV,
  inodeArgv,
  isPlainPath,
  isRootRead,
  MONITOR_ROOT_LOGS,
  SUPERVISOR_ARGV,
  UNIT_PATTERN,
} from '../values';
import { access, MARKER } from './framing';

// Monitor applet design §4.4 and MON-17: every value a read script inserts is checked against its pattern and
// shellQuote'd; a value from the Server that would go back into a command is checked first; root runs only the
// applet's shapes. That they parse as bash is test/monitor/scripts.test.ts's.

const HOSTILE = "'; rm -rf / #";
type FileCursor = Extract<SourceCursor, { origin: 'file' }>;
const file = (extra: Partial<FileCursor> = {}): FileCursor => ({
  id: 'nginx:shop.access',
  origin: 'file',
  kind: 'nginxAccess',
  path: '/var/log/nginx/shop.access.log',
  root: true,
  envFile: null,
  offset: 120,
  inode: '4242',
  safe: true,
  ...extra,
});

describe('values', () => {
  it('reads only plain paths under the usual roots or an app’s deploy path', () => {
    for (const path of [
      '/var/log/nginx/shop.access.log',
      '/var/www/shop/current/storage/logs/laravel.log',
      '/srv/app/storage/logs/laravel-2026-11-14.log',
      '/home/deploy/shop/storage/logs/laravel.log',
      '/opt/app/log/app.log',
    ])
      expect(isPlainPath(path), path).toBe(true);
    for (const path of [
      '/etc/shadow',
      '/var/log/../../etc/shadow',
      '/var/log/./nginx/x.log',
      'var/log/nginx/x.log',
      '/home/x.log',
      '/var/log/nginx/a b.log',
      '/var/log/nginx/$(id).log',
      `/var/log/nginx/${HOSTILE}`,
      '/data/shop/storage/logs/laravel.log',
    ])
      expect(isPlainPath(path), path).toBe(false);
    expect(isPlainPath('/data/shop/storage/logs/laravel.log', ['/data/shop'])).toBe(true);
    expect(isPlainPath('/data/shopping/x.log', ['/data/shop'])).toBe(false);
  });

  it('checks units, containers and cursors from the Server before they go back into a command', () => {
    expect(UNIT_PATTERN.test('php8.3-fpm.service')).toBe(true);
    expect(UNIT_PATTERN.test('postgresql@16-main.service')).toBe(true);
    expect(UNIT_PATTERN.test('nginx.service; reboot')).toBe(false);
    expect(UNIT_PATTERN.test('nginx')).toBe(false);
    expect(CONTAINER_PATTERN.test('shop-redis-1')).toBe(true);
    expect(CONTAINER_PATTERN.test('-v')).toBe(false);
    expect(CURSOR_PATTERN.test('s=0a1b;i=2c3;b=4d5;m=6e;t=7f;x=8a')).toBe(true);
    expect(CURSOR_PATTERN.test("s=1'; id")).toBe(false);
  });

  it('lets root read only logs in root’s fixed folders, and their .1', () => {
    for (const path of [
      '/var/log/nginx/shop.error.log',
      '/var/log/nginx/shop.error.log.1',
      '/var/log/php8.3-fpm.log',
      '/var/log/auth.log',
      '/var/log/secure',
      '/var/log/mysql/error.log',
      '/var/log/postgresql/postgresql-16-main.log',
      '/var/log/redis/redis-server.log',
      '/var/log/supervisor/shop-worker.log',
    ])
      expect(MONITOR_ROOT_LOGS.test(path), path).toBe(true);
    for (const path of [
      '/var/log/nginx/../../etc/shadow',
      '/var/log/syslog',
      '/var/www/shop/storage/logs/laravel.log',
      '/var/log/nginx/shop.access.log.2.gz',
    ])
      expect(MONITOR_ROOT_LOGS.test(path), path).toBe(false);
  });

  it('allows root’s argv only in the applet’s shapes, of listed paths', () => {
    const path = '/var/log/nginx/shop.access.log';
    const listed = new Set([path, `${path}.1`]);
    expect(isRootRead(SUPERVISOR_ARGV, listed)).toBe(true);
    expect(isRootRead(DOCKER_ARGV, listed)).toBe(true);
    expect(isRootRead(checkArgv([path]), listed)).toBe(true);
    expect(isRootRead(inodeArgv([path, `${path}.1`]), listed)).toBe(true);
    expect(isRootRead(['tail', '-c', '+1', '--', path], listed)).toBe(true);
    expect(checkArgv([path])).toEqual([
      'stat',
      '-c',
      LOG_STAT_FORMAT,
      '--',
      '/var/log',
      '/var/log/nginx',
      path,
    ]);
    for (const argv of [
      ['cat', path],
      ['supervisorctl', 'stop', 'all'],
      ['docker', 'ps'],
      ['tail', '-c', '+1', '--', '/etc/shadow'],
      inodeArgv(['/etc/shadow']),
      inodeArgv(['/var/log/nginx/other.log']),
      ['bash', '-c', 'id'],
    ])
      expect(isRootRead(argv, listed), argv.join(' ')).toBe(false);
  });
});

describe('the read scripts', () => {
  it('start with their header, run the one function, and refuse a marker that isn’t 32 hex characters', () => {
    const script = accessScript(MARKER);
    expect(script.startsWith(MONITOR_HEADER)).toBe(true);
    expect(script.trimEnd().endsWith('mon_access')).toBe(true);
    expect(script).toContain(`MON_MARKER='${MARKER}'`);
    expect(() => accessScript(`${MARKER}'`)).toThrow(/32 hex/);
  });

  it('leaves out a source, unit, cursor or container that fails its pattern', () => {
    const script = cycleScript(MARKER, {
      access: access(),
      budgetBytes: 1_048_576,
      pinned: ['nginx.service', `x.service${HOSTILE}`],
      sources: [
        file(),
        file({ id: 'evil', path: `/var/log/nginx/${HOSTILE}.log` }),
        file({ id: 'shadow', path: '/etc/shadow', root: true }),
        file({ id: 'up', path: '/var/log/nginx/../../etc/shadow' }),
        // The app's own log is the login's: root never reads a path outside root's folders.
        file({ id: 'app-as-root', path: '/var/www/shop/current/storage/logs/laravel.log', root: true }),
        file({ id: 'bad-env', root: false, envFile: `/var/www/shop/${HOSTILE}` }),
        {
          id: 'journal',
          origin: 'journal',
          kind: 'journal',
          kernel: false,
          cursor: `s=1${HOSTILE}`,
          units: 'nginx.service',
        },
        { id: 'docker:evil', origin: 'docker', kind: 'docker', container: '--privileged', since: 0 },
        {
          id: 'docker:redis',
          origin: 'docker',
          kind: 'docker',
          container: 'shop-redis-1',
          since: 1_794_000_000,
        },
      ],
    });
    expect(script).not.toContain(HOSTILE);
    expect(script).not.toContain('/etc/shadow');
    expect(script).not.toContain('--privileged');
    expect(script).toContain("MON_F_ID=('nginx:shop.access')");
    expect(script).toContain("MON_PINNED=('nginx.service')");
    expect(script).toContain("MON_JCURSOR=''");
    expect(script).toContain("MON_D_NAME=('shop-redis-1')");
    expect(isUsableFile(file({ offset: -1 }), [])).toBe(false);
    expect(isUsableFile(file({ inode: '12a' }), [])).toBe(false);
  });

  it('gives root its argv only with passwordless root, and reads root’s sources only after a passing check', () => {
    const rooted = cycleScript(MARKER, { access: access('sudo'), sources: [file()], budgetBytes: 1_048_576 });
    expect(rooted).toContain('MON_SUDO=1');
    expect(rooted).toContain("MON_SUPERVISOR=('supervisorctl' 'status')");
    expect(rooted).toContain(
      `MON_CHECK=('stat' '-c' '${LOG_STAT_FORMAT}' '--' '/var/log' '/var/log/nginx' '/var/log/nginx/shop.access.log' '/var/log' '/var/log/nginx' '/var/log/nginx/shop.access.log.1')`,
    );
    expect(rooted).toContain(
      "MON_INODES=('stat' '-c' '%i %s %n' '--' '/var/log/nginx/shop.access.log' '/var/log/nginx/shop.access.log.1')",
    );
    expect(rooted).toContain("MON_F_SAFE=('1')");

    const first = cycleScript(MARKER, {
      access: access('sudo'),
      sources: [file({ safe: false })],
      budgetBytes: 1,
    });
    expect(first).toContain("MON_F_SAFE=('0')");

    for (const privilege of ['none', 'sudoPassword'] as const) {
      const plain = cycleScript(MARKER, {
        access: access(privilege),
        sources: [file()],
        budgetBytes: 1_048_576,
      });
      expect(plain).toContain('MON_SUDO=0');
      expect(plain).toContain('MON_SUPERVISOR=()');
      expect(plain).toContain('MON_DOCKER=()');
      expect(plain).toContain('MON_CHECK=()');
      expect(plain).toContain("MON_F_SAFE=('0')");
    }
  });

  it('reads at most 1 MiB a source, within the cycle’s budget', () => {
    const script = cycleScript(MARKER, {
      access: access(),
      sources: [
        file(),
        file({ id: 'b', root: false, path: '/var/www/shop/current/storage/logs/laravel.log' }),
      ],
      budgetBytes: 4 * 1024 * 1024,
    });
    expect(script).toContain("MON_F_MAX=('1048576' '1048576')");
    expect(script).toContain('MON_BUDGET=4194304');
    expect(script).toContain('MON_JUMP=262144');
    expect(() => cycleScript(MARKER, { access: access(), sources: [], budgetBytes: -1 })).toThrow(
      /whole number/,
    );
  });

  it('runs needrestart and Livepatch as root only when it can, and picks dnf 5’s subcommands by its version', () => {
    expect(updatesScript(MARKER, 'apt', access('sudo'))).toContain("MON_NEEDRESTART=('needrestart' '-b')");
    expect(updatesScript(MARKER, 'apt', access('none'))).toContain('MON_NEEDRESTART=()');
    expect(updatesScript(MARKER, 'dnf', access('none', { dnf5: true }))).toContain('MON_DNF5=1');
    expect(updatesScript(MARKER, 'apt', access())).toContain('MON_TIMEOUT=60');
  });

  it('discovers only apps whose paths are plain', () => {
    const script = discoverScript(MARKER, [
      { path: '/data/shop', livePath: '/data/shop/current', envFile: '/data/shop/shared/.env' },
      { path: '/data/../etc', livePath: '/data/../etc/current', envFile: null },
      { path: `/srv/${HOSTILE}`, livePath: '/srv/x', envFile: null },
    ]);
    expect(script).toContain("MON_APP_PATH=('/data/shop')");
    expect(script).toContain("MON_APP_ENV=('/data/shop/shared/.env')");
    expect(script).not.toContain(HOSTILE);
    expect(script).not.toContain('/data/../etc');
  });
});
