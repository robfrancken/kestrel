import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { LOG_STAT_FORMAT } from '#core/servers/logs/shapes';
import { envFor, planCycle } from '../plan';
import {
  accessScript,
  checkScript,
  cycleScript,
  discoverScript,
  MONITOR_HEADER,
  updatesScript,
} from '../script';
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
import { access, MARKER, source } from './framing';

// Monitor applet design §4.4 and MON-17: every value a read script inserts is checked against its pattern and
// shellQuote'd; a value from the Server that would go back into a command is checked first; root runs only the
// applet's shapes; a cursor this reader didn't write starts its source again. That the scripts parse as bash is
// test/monitor/scripts.test.ts's.

const HOSTILE = "'; rm -rf / #";
const NGINX = '/var/log/nginx/shop.access.log';
const APP = '/var/www/shop/current/storage/logs/laravel.log';

describe('values', () => {
  it('reads only plain paths under the usual roots or an app’s deploy path', () => {
    for (const path of [
      NGINX,
      APP,
      '/srv/app/x.log',
      '/home/deploy/shop/storage/logs/laravel.log',
      '/opt/app/a.log',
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
    expect(UNIT_PATTERN.test('--root.service')).toBe(false);
    expect(CONTAINER_PATTERN.test('shop-redis-1')).toBe(true);
    expect(CONTAINER_PATTERN.test('-v')).toBe(false);
    expect(CURSOR_PATTERN.test('s=0a1b;i=2c3;b=4d5;m=6e;t=7f;x=8a')).toBe(true);
    expect(CURSOR_PATTERN.test("s=1'; id")).toBe(false);
  });

  it('lets root read only logs in root’s fixed folders, and their .1', () => {
    for (const path of [
      '/var/log/nginx/shop.error.log',
      `${NGINX}.1`,
      '/var/log/php8.3-fpm.log',
      '/var/log/auth.log',
      '/var/log/secure',
      '/var/log/mysql/error.log',
      '/var/log/postgresql/postgresql-16-main.log',
      '/var/log/redis/redis-server.log',
      '/var/log/supervisor/shop-worker.log',
    ])
      expect(MONITOR_ROOT_LOGS.test(path), path).toBe(true);
    for (const path of ['/var/log/nginx/../../etc/shadow', '/var/log/syslog', APP, `${NGINX}.2.gz`])
      expect(MONITOR_ROOT_LOGS.test(path), path).toBe(false);
  });

  it('allows root’s argv only in the applet’s shapes, of listed paths', () => {
    const listed = new Set([NGINX, `${NGINX}.1`]);
    expect(isRootRead(SUPERVISOR_ARGV, listed)).toBe(true);
    expect(isRootRead(DOCKER_ARGV, listed)).toBe(true);
    expect(isRootRead(checkArgv([NGINX]), listed)).toBe(true);
    expect(isRootRead(inodeArgv([NGINX, `${NGINX}.1`]), listed)).toBe(true);
    expect(isRootRead(['tail', '-c', '+1', '--', NGINX], listed)).toBe(true);
    expect(checkArgv([NGINX])).toEqual([
      'stat',
      '-c',
      LOG_STAT_FORMAT,
      '--',
      '/var/log',
      '/var/log/nginx',
      NGINX,
    ]);
    for (const argv of [
      ['cat', NGINX],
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

describe('the cycle’s plan', () => {
  it('refuses a source whose id or locator fails its pattern, and root’s outside root’s folders', () => {
    const plan = planCycle([
      source('nginx', 'file', NGINX, { root: true }),
      source('evil', 'file', `/var/log/nginx/${HOSTILE}.log`),
      source('up', 'file', '/var/log/nginx/../../etc/shadow'),
      source('app-as-root', 'file', APP, { root: true }),
      source(`id${HOSTILE}`, 'file', APP),
      source('journal:x', 'journal', `x.service${HOSTILE}`),
      source('docker:evil', 'docker', '--privileged'),
    ]);
    expect(plan.files.map((file) => file.id)).toEqual(['nginx']);
    expect(plan.refused).toEqual(['evil', 'up', 'app-as-root', `id${HOSTILE}`, 'journal:x', 'docker:evil']);
  });

  it('refuses, for a root login, every file that isn’t one of root’s own: one a user added included', () => {
    const plan = planCycle(
      [
        source('nginx', 'file', NGINX, { root: true }),
        source('app', 'file', APP),
        source('added', 'file', '/srv/shop/custom.log'),
        source('journal:nginx.service', 'journal', 'nginx.service'),
      ],
      true,
    );
    expect(plan.files.map((file) => file.id)).toEqual(['nginx']);
    expect(plan.unsafe).toEqual(['app', 'added']);
    expect(plan.journal.units).toEqual(['nginx.service']);
    expect(planCycle([source('app', 'file', APP)]).unsafe).toEqual([]);
  });

  it('starts a source again from a cursor it didn’t write, as a backfill', () => {
    const plan = planCycle([
      source('a', 'file', APP, { cursor: { offset: 120, inode: '42' } }),
      source('b', 'file', APP, { cursor: { offset: -1, inode: '42' } }),
      source('c', 'file', APP, { cursor: 'junk' }),
    ]);
    expect(plan.files.map((file) => [file.id, file.fresh, file.offset, file.inode])).toEqual([
      ['a', false, 120, '42'],
      ['b', true, 0, ''],
      ['c', true, 0, ''],
    ]);
    expect(plan.files[0]?.envFile).toBe('/var/www/shop/current/.env');
    expect(envFor('/var/log/nginx/x.log')).toBeNull();
  });

  it('keeps the journal cursor only for the unit set it was taken for', () => {
    const at = (units: string) => ({ cursor: 's=1;i=2', units });
    const same = planCycle([
      source('j:n', 'journal', 'nginx.service', { cursor: at('nginx.service php8.3-fpm.service') }),
      source('j:p', 'journal', 'php8.3-fpm.service', { cursor: at('nginx.service php8.3-fpm.service') }),
      source('k', 'journal', 'kernel', { cursor: { cursor: 's=9', units: '' } }),
    ]);
    expect(same.journal).toMatchObject({ units: ['nginx.service', 'php8.3-fpm.service'], cursor: 's=1;i=2' });
    expect(same.kernel).toEqual({ id: 'k', cursor: 's=9' });
    const added = planCycle([
      source('j:n', 'journal', 'nginx.service', { cursor: at('nginx.service') }),
      source('j:r', 'journal', 'redis-server.service'),
    ]);
    expect(added.journal.cursor).toBeNull();
    const forged = planCycle([
      source('j:n', 'journal', 'nginx.service', { cursor: { cursor: "x'; id", units: '' } }),
    ]);
    expect(forged.journal.cursor).toBeNull();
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

  it('puts only checked values in the cycle, each quoted', () => {
    const plan = planCycle([
      source('nginx', 'file', NGINX, { root: true }),
      source('evil', 'file', `/var/log/nginx/${HOSTILE}.log`),
      source('j:n', 'journal', 'nginx.service'),
      source('docker:redis', 'docker', 'shop-redis-1', { cursor: { since: 1_794_000_000 } }),
    ]);
    const script = cycleScript(MARKER, { plan, access: access(), budgetBytes: 1_048_576 });
    expect(script).not.toContain(HOSTILE);
    expect(script).toContain("MON_F_ID=('nginx')");
    expect(script).toContain("MON_JOURNAL=('nginx.service')");
    expect(script).toContain("MON_D_NAME=('shop-redis-1')");
    expect(script).toContain("MON_D_SINCE=('1794000000')");
  });

  it('gives root its argv only with passwordless root', () => {
    const plan = planCycle([
      source('nginx', 'file', NGINX, { root: true, cursor: { offset: 1, inode: '2' } }),
    ]);
    const rooted = cycleScript(MARKER, { plan, access: access('sudo'), budgetBytes: 1_048_576 });
    expect(rooted).toContain('MON_SUDO=1');
    expect(rooted).toContain("MON_SUPERVISOR=('supervisorctl' 'status')");
    expect(rooted).toContain(
      `MON_CHECK=('stat' '-c' '${LOG_STAT_FORMAT}' '--' '/var/log' '/var/log/nginx' '${NGINX}' '/var/log' '/var/log/nginx' '${NGINX}.1')`,
    );
    expect(rooted).toContain(`MON_INODES=('stat' '-c' '%i %s %n' '--' '${NGINX}' '${NGINX}.1')`);
    for (const privilege of ['none', 'sudoPassword'] as const) {
      const plain = cycleScript(MARKER, { plan, access: access(privilege), budgetBytes: 1_048_576 });
      expect(plain).toContain('MON_SUDO=0');
      expect(plain).toContain('MON_SUPERVISOR=()');
      expect(plain).toContain('MON_DOCKER=()');
      expect(plain).toContain('MON_CHECK=()');
      expect(plain).toContain('MON_F_ID=()');
    }
  });

  it('reads at most 1 MiB a source, within the cycle’s budget, and a first read is a backfill', () => {
    const plan = planCycle([
      source('nginx', 'file', NGINX, { root: true }),
      source('app', 'file', APP, { cursor: { offset: 5, inode: '7' } }),
    ]);
    const script = cycleScript(MARKER, { plan, access: access(), budgetBytes: 4 * 1024 * 1024 });
    expect(script).toContain("MON_F_MAX=('1048576' '1048576')");
    expect(script).toContain("MON_F_NEW=('1' '0')");
    expect(script).toContain("MON_F_ENV=('' '/var/www/shop/current/.env')");
    expect(script).toContain('MON_BUDGET=4194304');
    expect(script).toContain('MON_JUMP=262144');
    expect(() => cycleScript(MARKER, { plan, access: access(), budgetBytes: -1 })).toThrow(/whole number/);
  });

  it('reads the user’s pins in detail, each checked again against the contract’s unit pattern', () => {
    const script = cycleScript(MARKER, {
      plan: planCycle([]),
      access: access(),
      budgetBytes: 1024,
      pinned: ['nginx.service', 'docker.socket', '-x.service', `cron.service${HOSTILE}`, 'x.device'],
    });
    expect(script).toContain("MON_PINNED=('nginx.service' 'docker.socket')");
    expect(script).not.toContain(HOSTILE);
    expect(cycleScript(MARKER, { plan: planCycle([]), access: access(), budgetBytes: 1024 })).toContain(
      'MON_PINNED=()',
    );
  });

  it('runs needrestart and Livepatch as root only when it can', () => {
    expect(updatesScript(MARKER, 'apt', 'sudo', true)).toContain("MON_NEEDRESTART=('needrestart' '-b')");
    expect(updatesScript(MARKER, 'apt', null, true)).toContain('MON_NEEDRESTART=()');
    expect(updatesScript(MARKER, 'apt', null, true)).toContain('MON_LIVEPATCH=()');
    // needrestart too old to run safely (CVE-2024-48990) runs neither as root nor as the login.
    const old = updatesScript(MARKER, 'apt', 'sudo', false);
    expect(old).toContain('MON_NEEDRESTART=()');
    expect(old).toContain('MON_NR=0');
    expect(updatesScript(MARKER, 'apt', 'sudo', true)).toContain('MON_NR=1');
    expect(updatesScript(MARKER, 'apt', 'root', true)).toContain('MON_TIMEOUT=60');
  });

  it('discovers only apps whose paths are plain, and checks only root’s logs', () => {
    const script = discoverScript(MARKER, [
      { path: '/data/shop', livePath: '/data/shop/current', envFile: '/data/shop/shared/.env' },
      { path: '/data/../etc', livePath: '/data/../etc/current', envFile: null },
      { path: `/srv/${HOSTILE}`, livePath: '/srv/x', envFile: null },
    ]);
    expect(script).toContain("MON_APP_PATH=('/data/shop')");
    expect(script).not.toContain(HOSTILE);
    expect(script).not.toContain('/data/../etc');
    const check = checkScript(MARKER, [NGINX, APP, '/etc/shadow']);
    expect(check).toContain(`'${NGINX}'`);
    expect(check).not.toContain(APP);
    expect(check).not.toContain('/etc/shadow');
  });
});

// WP 16.14: a login with no sudo of its own reads as root through the monitor login's read helper, by subcommand.
describe('through the read helper', () => {
  const HELPER_PATH = `/usr/local/lib/${brand.executableName}/monitor-read`;
  const helper = { sources: [{ id: NGINX, path: NGINX }] };
  const viaHelper = access('none', { helper });

  it('asks mon_access to look for it, and runs root’s reads by its subcommands', () => {
    expect(accessScript(MARKER)).toContain(`MON_HELPER_AT='${HELPER_PATH}'`);
    const plan = planCycle([
      source(NGINX, 'file', NGINX, { root: true, kind: 'nginxAccess' }),
      source('/var/log/auth.log', 'file', '/var/log/auth.log', { root: true, kind: 'auth' }),
      source('docker:redis', 'docker', 'redis'),
    ]);
    const script = cycleScript(MARKER, { plan, access: viaHelper, budgetBytes: 1024 * 1024 });
    expect(script).toContain(`MON_HELPER='${HELPER_PATH}'`);
    expect(script).toContain('MON_SUDO=0');
    expect(script).toContain("MON_SUPERVISOR=('supervisor')");
    expect(script).toContain("MON_DOCKER=('docker-ps')");
    // Only a listed log, by its id; root's argv never.
    expect(script).toContain(`MON_CHECK=('stat' '${NGINX}')`);
    expect(script).toContain('MON_INODES=()');
    expect(script).toContain(`MON_F_ID=('${NGINX}')`);
    expect(script).not.toContain("'/var/log/auth.log'");
    expect(script).not.toContain(`'${LOG_STAT_FORMAT}'`);
    expect(updatesScript(MARKER, 'apt', 'helper', true)).toContain("MON_NEEDRESTART=('needrestart')");
    expect(updatesScript(MARKER, 'apt', 'helper', true)).toContain("MON_LIVEPATCH=('livepatch')");
    expect(updatesScript(MARKER, 'apt', 'helper', false)).toContain('MON_NEEDRESTART=()');
    // Its own sudo wins over the helper.
    expect(cycleScript(MARKER, { plan, access: access('sudo', { helper }), budgetBytes: 1024 })).toContain(
      "MON_HELPER=''",
    );
  });

  it('gives discovery’s check both, so the script reads with sudo when it has it, else the helper’s stat', () => {
    const script = checkScript(MARKER, [NGINX, '/var/log/auth.log'], helper);
    expect(script).toContain(`MON_HELPER='${HELPER_PATH}'`);
    expect(script).toContain(`MON_HCHECK=('stat' '${NGINX}')`);
    expect(script).toContain(`'${LOG_STAT_FORMAT}'`);
    expect(checkScript(MARKER, [NGINX])).toContain("MON_HELPER=''");
  });
});
