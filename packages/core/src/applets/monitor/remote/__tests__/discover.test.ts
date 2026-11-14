import { describe, expect, it } from 'vitest';

import { accessRead, parseLogin } from '../access';
import { discoveryRead, nginxServers, parseDiscovery, type RootCheck } from '../discover';
import { fixture, frame, framed, framedLines, probe } from './framing';

// Monitor applet design §4.2 and §4.4 "Discovery" and "Access": nginx's sites, the logs found with whether the login
// can read them, the apps, the units worth watching, each source's availability and why, and the gaps on the page.

const SITE = '/etc/nginx/sites-enabled/shop';
const APP = '/var/www/shop/current';
const ACCESS = '/var/log/nginx/shop.access.log';
const ERRORS = '/var/log/nginx/shop.error.log';
const LARAVEL = `${APP}/storage/logs/laravel.log`;

/** What mon_discover sends for Ubuntu 24.04's shop site, as `login` with `groups`. */
function scan(groups = 'deploy sudo', readable = { nginx: false, laravel: true, env: true }) {
  return framed([
    frame('login', 'deploy'),
    frame('groups', groups),
    frame('tool', 'journalctl'),
    frame('tool', 'apt-get'),
    frame('tool', 'supervisorctl'),
    ...framedLines('os', fixture('ubuntu-24.04', 'os-release.txt')),
    ...framedLines('unit', fixture('ubuntu-24.04', 'systemctl-units.txt')),
    ...(fixture('ubuntu-24.04', 'nginx-site.conf') ?? '').split('\n').map((line) => frame('ngx', SITE, line)),
    frame('logf', ACCESS, 1, readable.nginx ? 1 : 0),
    frame('logf', ERRORS, 1, readable.nginx ? 1 : 0),
    frame('fpm', '8.3'),
    frame('fpmlog', '/var/log/php8.3-fpm.log'),
    frame('logf', '/var/log/php8.3-fpm.log', 1, 0),
    frame('logf', '/var/log/auth.log', 1, 0),
    frame(
      'supconf',
      '/etc/supervisor/conf.d/shop.conf',
      'stdout_logfile=/var/www/shop/storage/logs/worker.log',
    ),
    frame('logf', '/var/www/shop/storage/logs/worker.log', 1, 1),
    frame('app', APP, 'deploy', ''),
    frame('logf', LARAVEL, 1, readable.laravel ? 1 : 0),
    frame('env', APP, readable.env ? 1 : 0),
  ]);
}
const check = (
  verdicts: [string, RootCheck['verdicts'] extends ReadonlyMap<string, infer V> ? V : never][],
): RootCheck => ({
  root: true,
  verdicts: new Map(verdicts),
  containers: ['shop-redis-1', '--evil'],
});

describe('discovery', () => {
  it('reads nginx’s server blocks: names, root, logs (not `off`) and TLS', () => {
    const servers = nginxServers(fixture('ubuntu-24.04', 'nginx-site.conf') ?? '');
    expect(servers[0]).toMatchObject({
      names: ['shop.example.com', 'www.shop.example.com'],
      roots: ['/var/www/shop/current/public'],
      accessLogs: [ACCESS],
      errorLogs: [ERRORS],
      tls: true,
    });
    expect(servers.at(-1)?.tls).toBe(false);
  });

  it('finds the logs with their parsers, the app, the OS and the units worth watching', () => {
    const found = parseDiscovery(scan(), []);
    expect(found.os).toMatchObject({ id: 'ubuntu', version: '24.04' });
    expect(Object.fromEntries(found.files.map((file) => [file.path, file.kind]))).toMatchObject({
      [ACCESS]: 'nginxAccess',
      [ERRORS]: 'nginxError',
      '/var/log/php8.3-fpm.log': 'phpFpm',
      '/var/log/auth.log': 'auth',
      '/var/www/shop/storage/logs/worker.log': 'worker',
      [LARAVEL]: 'laravel',
    });
    expect(found.apps).toEqual([
      {
        path: APP,
        livePath: APP,
        envFile: `${APP}/.env`,
        envReadable: true,
        from: 'nginx',
        owner: 'deploy',
        liveRelease: null,
      },
    ]);
    expect(found.units).toContain('nginx.service');
    expect(found.units).toContain('suite-backup-shop.service');
    expect(found.units).not.toContain('getty@tty1.service');
  });

  it('gives each source its availability: the login’s, root’s after the check, or why not', () => {
    const found = parseDiscovery(scan(), []);
    const read = discoveryRead(
      found,
      parseLogin(scan()),
      check([
        [ACCESS, null],
        [ERRORS, 'unsafeLogPath'],
        ['/var/log/php8.3-fpm.log', null],
        ['/var/log/auth.log', null],
      ]),
    );
    const byId = new Map(read.sources.map((source) => [source.id, source]));
    expect(byId.get(ACCESS)).toMatchObject({
      root: true,
      available: true,
      reason: null,
      maskedBy: 'shape',
      appRoot: null,
    });
    expect(byId.get(ERRORS)).toMatchObject({ root: false, available: false, reason: 'unsafeLogPath' });
    expect(byId.get(LARAVEL)).toMatchObject({ root: false, available: true, maskedBy: 'env', appRoot: APP });
    // Not in adm or systemd-journal: the journal shows why.
    expect(byId.get('journal:nginx.service')).toMatchObject({
      origin: 'journal',
      locator: 'nginx.service',
      available: false,
      reason: 'journalGroup',
    });
    expect(byId.get('journal:kernel')).toMatchObject({ locator: 'kernel' });
    expect(byId.get('docker:shop-redis-1')).toMatchObject({ origin: 'docker', root: true, available: true });
    expect(byId.has('docker:--evil')).toBe(false);
    expect(read.knownUnits).toContain('nginx.service');
    expect(read.releases).toEqual([{ appPath: APP, livePath: APP, release: null }]);
  });

  it('says what the login lacks: adm for nginx’s logs without root, unreadable app files, an unreadable .env', () => {
    const unread = scan('deploy', { nginx: false, laravel: false, env: false });
    const found = parseDiscovery(unread, []);
    const noRoot = discoveryRead(found, parseLogin(unread), {
      root: false,
      verdicts: new Map(),
      containers: [],
    });
    const byId = new Map(noRoot.sources.map((source) => [source.id, source]));
    expect(byId.get(ACCESS)).toMatchObject({ available: false, reason: 'admGroup' });
    expect(byId.get('/var/log/php8.3-fpm.log')).toMatchObject({ available: false, reason: 'sudoRequired' });
    expect(byId.get(LARAVEL)).toMatchObject({ available: false, reason: 'unreadable', maskedBy: 'shape' });

    const access = accessRead(probe('none'), parseLogin(unread), found);
    expect(access).toMatchObject({ login: 'deploy', privilege: 'none', family: 'apt', appUser: true });
    expect(access.os).toMatchObject({ id: 'ubuntu' });
    const gaps = Object.fromEntries(access.gaps.map((gap) => [gap.gap, gap.affects]));
    expect(gaps).toMatchObject({
      admGroup: [ACCESS, ERRORS, '/var/log/auth.log'],
      journalGroup: ['journal'],
      sudo: ['/var/log/php8.3-fpm.log'],
      supervisor: ['supervisor'],
      appFiles: [LARAVEL],
      envUnreadable: [LARAVEL],
    });
  });

  it('runs needrestart only at 3.8 or the distro’s patched build, and names an older one (CVE-2024-48990)', () => {
    const found = parseDiscovery(scan(), []);
    const login = (version: string | null) =>
      parseLogin(
        framed([
          frame('login', 'root'),
          frame('tool', 'apt-get'),
          frame('tool', 'needrestart'),
          ...(version === null ? [] : [frame('needrestart.version', version)]),
        ]),
      );
    const debian = { ...probe('root'), os: { id: 'debian', version: '12', pretty: 'Debian 12' } };
    for (const [server, version, safe] of [
      [probe('root'), '3.6-7ubuntu4.1', false],
      [probe('root'), '3.6-7ubuntu4.3', true],
      [probe('root'), '3.6-7ubuntu4.5', true],
      // 22.04's patched build is still older than 24.04's.
      [probe('root'), '3.5-5ubuntu2.2', false],
      [probe('root'), '3.8-1', true],
      [probe('root'), '1:3.11-1', true],
      [probe('root'), null, false],
      [debian, '3.6-4+deb12u1', false],
      [debian, '3.6-4+deb12u2', true],
    ] as const) {
      const access = accessRead(server, login(version), found);
      expect(access.tools.needrestart, `${version}`).toBe(safe);
      expect(
        access.gaps.find((gap) => gap.gap === 'needrestartOld'),
        `${version}`,
      ).toEqual(safe ? undefined : { gap: 'needrestartOld', affects: ['updates'] });
    }
  });

  it('reads, for a root login, only root’s own logs and those through the safe-read check, never an app’s', () => {
    const asRoot = scan('root', { nginx: true, laravel: true, env: true });
    const read = discoveryRead(
      parseDiscovery(asRoot, []),
      { ...parseLogin(asRoot), login: 'root' },
      check([
        [ACCESS, null],
        [ERRORS, 'unsafeLogPath'],
      ]),
    );
    const of = (id: string) => read.sources.find((source) => source.id === id);
    expect(of(ACCESS)).toMatchObject({ root: true, available: true, reason: null });
    expect(of(ERRORS)).toMatchObject({ root: false, available: false, reason: 'unsafeLogPath' });
    // An app's logs sit in folders the app's user owns: a link there could point at /etc/shadow.
    for (const path of [LARAVEL, '/var/www/shop/storage/logs/worker.log'])
      expect(of(path), path).toMatchObject({ root: false, available: false, reason: 'unsafeLogPath' });
  });

  it('has no gaps for a root login, and lists an app from the server-apps seam with its release', () => {
    const rootScan = scan('root');
    const app = {
      projectId: 'p1',
      environmentKey: 'production',
      path: '/var/www/shop',
      livePath: APP,
      envFile: '/var/www/shop/shared/.env',
      logSources: [],
      history: () => Promise.resolve([]),
    };
    const withSeam = parseDiscovery(
      framed([
        frame('app', '/var/www/shop', 'deploy', '/var/www/shop/releases/20261114100000'),
        frame('env', '/var/www/shop', 1),
      ]),
      [app],
    );
    expect(withSeam.apps[0]).toMatchObject({
      from: 'deploy',
      livePath: APP,
      liveRelease: '/var/www/shop/releases/20261114100000',
    });
    const access = accessRead(
      probe('root'),
      { ...parseLogin(rootScan), login: 'root' },
      parseDiscovery(rootScan, []),
    );
    expect(access.gaps).toEqual([]);
  });

  it('reads the monitor login’s read helper: what it lists is no gap, what it doesn’t needs sudo (WP 16.14)', () => {
    const withHelper = framed([
      frame('login', 'suite-monitor'),
      frame('groups', 'suite-monitor adm systemd-journal'),
      frame('tool', 'journalctl'),
      frame('tool', 'docker'),
      frame('tool', 'supervisorctl'),
      frame('helper', 1),
      frame('hsrc', '# managed header'),
      frame('hsrc', `/var/log/php8.3-fpm.log\t/var/log/php8.3-fpm.log`),
      frame('hsrc', 'bad\t/etc/shadow'),
      frame('logf', '/var/log/php8.3-fpm.log', 1, 0),
      frame('logf', '/var/log/mariadb/mariadb.log', 1, 0),
    ]);
    const login = parseLogin(withHelper);
    expect(login.helper).toEqual({
      sources: [{ id: '/var/log/php8.3-fpm.log', path: '/var/log/php8.3-fpm.log' }],
    });
    const access = accessRead(probe('none'), login, parseDiscovery(withHelper, []));
    expect(access.helper).toEqual(login.helper);
    const gaps = Object.fromEntries(access.gaps.map((gap) => [gap.gap, gap.affects]));
    expect(gaps['sudo']).toEqual(['/var/log/mariadb/mariadb.log']);
    expect(gaps['docker']).toBeUndefined();
    expect(gaps['supervisor']).toBeUndefined();
    expect(parseLogin(scan()).helper).toBeNull();
  });
});
