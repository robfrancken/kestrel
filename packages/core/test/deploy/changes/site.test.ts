import { brand } from '@suite/brand';
import type {
  DeployProjectSection,
  DeploySite,
  Project,
  Server,
  ServerChangeRequest,
  ServerOperation,
  ServerProbe,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { LinkedEnvironment, PlannedFile, PlannedOperation } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { renderSite, site } from '#core/applets/deploy/changes/areas/site';
import { appUserOf } from '#core/applets/deploy/changes/environments';
import { stampHeader } from '#core/applets/deploy/changes/header';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { checkOperations } from '#core/applets/deploy/changes/script';
import { managedName } from '#core/applets/deploy/changes/templates';

// A site's nginx file and PHP-FPM pool (deploy Phase 2 plan §3.4, PR 10): rendered from the project file's `site`,
// root's files run by the app's user, every value checked against its file format (§4.2), validated and reloaded.

const exe = brand.executableName;
const name = managedName('/var/www/shop');
const AVAILABLE = `/etc/nginx/sites-available/${name}.conf`;
const ENABLED = `/etc/nginx/sites-enabled/${name}.conf`;
const POOL = `/etc/php/8.3/fpm/pool.d/${name}.conf`;
/** The programs a change set may run (review of #284). */
const PROGRAMS = /^(?:nginx|php-fpm\d+\.\d+|systemctl|ln|rm|install)$/;

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'staging' } as Server;

const probe: ServerProbe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  uptimeSeconds: 100,
  load: [0, 0, 0],
  memory: { totalKb: 1, availableKb: 1 },
  disk: { totalKb: 1, freeKb: 1 },
  privilege: 'sudo',
  home: '/home/deploy',
  php: [
    { version: '8.3', fpm: 'active', cliDefault: true },
    { version: '8.2', fpm: 'active', cliDefault: false },
  ],
  services: [],
  tools: { nginx: 'nginx version: nginx/1.24.0', supervisor: null, certbot: null, ufw: null },
  probedAt: '2026-10-24T09:00:00.000Z',
};

const SITE: DeploySite = {
  domains: ['shop.example.com', 'www.shop.example.com'],
  tls: 'none',
  clientMaxBodySize: '64m',
};

function environment(patch: { site?: Partial<DeploySite> | null; path?: string } = {}): LinkedEnvironment {
  const path = patch.path ?? '/var/www/shop';
  const section = {
    recipe: { strategy: 'releases', php: '8.3' },
    environments: {},
  } as unknown as DeployProjectSection;
  return {
    project: { id: 'p1', name: 'Shop' } as Project,
    environment: { key: 'staging', name: 'Staging', tag: 'staging' },
    settings: { path, ...(patch.site === null ? {} : { site: { ...SITE, ...patch.site } }) },
    section,
  };
}

const request = (action: 'apply' | 'remove'): Extract<ServerChangeRequest, { area: 'site' }> => ({
  area: 'site',
  projectId: 'p1',
  environmentKey: 'staging',
  action,
});

function plan(
  action: 'apply' | 'remove',
  env = environment(),
  live = new Map<string, LiveFile>(),
  options: { appUser?: string; probe?: ServerProbe } = {},
) {
  return site.plan({
    request: request(action),
    server,
    probe: options.probe ?? probe,
    privilege: 'sudo',
    environment: env,
    appUser: options.appUser ?? 'deploy',
    live,
  });
}

const files = (operations: PlannedOperation[]) =>
  operations.filter((op): op is PlannedFile => op.kind === 'file');
const argvs = (operations: PlannedOperation[]) =>
  operations.flatMap((op) => (op.kind === 'command' ? [op.argv] : []));
const bodyOf = (operations: PlannedOperation[], path: string) =>
  files(operations).find((op) => op.path === path)?.body ?? null;
const golden = (text: string | null) => (text ?? '').replaceAll(exe, '<exe>');
const live = (entries: Array<[string, string]>) =>
  new Map<string, LiveFile>(entries.map(([path, body]) => [path, { kind: 'file', text: body, hash: 'h' }]));

describe('the site area', () => {
  it('is the site area of the change-set engine, and reads every managed file; only apply needs the app’s user and certbot’s list', () => {
    expect(AREAS.site).toBe(site);
    expect(site.reads(request('apply'), environment())).toEqual({
      paths: [AVAILABLE],
      appUser: true,
      managed: true,
      certificates: true,
    });
    expect(site.reads(request('remove'), environment())).toEqual({
      paths: [AVAILABLE],
      appUser: false,
      managed: true,
      certificates: true,
    });
  });

  it('renders the nginx site and the pool as root’s files, the pool run by the app’s user', async () => {
    const { riskClass, operations } = plan('apply');
    expect(riskClass).toBe('write');
    expect(files(operations).map((op) => [op.path, op.owner, op.group, op.mode])).toEqual([
      [AVAILABLE, 'root', 'root', '0644'],
      [POOL, 'root', 'root', '0644'],
    ]);
    const nginx = bodyOf(operations, AVAILABLE) ?? '';
    // `current` resolves on each request, so a switch needs no PHP-FPM reload; logs stay in nginx's own folder.
    expect(nginx).toContain('fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;');
    expect(nginx).toContain(`access_log /var/log/nginx/${name}.access.log;`);
    expect(nginx).toContain(`error_log /var/log/nginx/${name}.error.log;`);
    expect(nginx).toContain(`location ^~ /.well-known/acme-challenge/ {\n        root /var/lib/${exe}/acme;`);
    expect(nginx).not.toContain('ssl_certificate');
    const pool = bodyOf(operations, POOL) ?? '';
    expect(pool).toContain('user = deploy\n');
    expect(pool).toContain(`listen = /run/php/${name}-8.3.sock\n`);
    expect(nginx).toContain(`fastcgi_pass unix:/run/php/${name}-8.3.sock;`);
    // fastcgi_params sets DOCUMENT_ROOT too: the last one wins, so `current` resolves.
    expect(nginx.indexOf('fastcgi_param DOCUMENT_ROOT $realpath_root;')).toBeGreaterThan(
      nginx.indexOf('include fastcgi_params;'),
    );
    // The master runs as root: no log it would open as root where the app's user could put a link.
    expect(pool).not.toMatch(/slowlog|error_log|access\.log/);
    await expect(golden(nginx)).toMatchFileSnapshot('golden/site.conf.golden');
    await expect(golden(pool)).toMatchFileSnapshot('golden/pool.conf.golden');
  });

  it('creates the ACME folder, writes, links, validates, then reloads PHP-FPM and nginx', () => {
    const { operations } = plan('apply');
    expect(operations.map((op) => (op.kind === 'command' ? op.why : op.kind))).toEqual([
      'other',
      'file',
      'file',
      'link',
      'validate',
      'validate',
      'reload',
      'reload',
    ]);
    expect(argvs(operations)).toEqual([
      ['install', '-d', '-m', '0755', `/var/lib/${exe}`, `/var/lib/${exe}/acme`],
      ['ln', '-sfn', '--', AVAILABLE, ENABLED],
      ['nginx', '-t'],
      ['php-fpm8.3', '-t'],
      ['systemctl', 'reload', 'php8.3-fpm'],
      ['systemctl', 'reload', 'nginx'],
    ]);
    expect(argvs(operations).every((argv) => PROGRAMS.test(argv[0] ?? ''))).toBe(true);
  });

  it('builds change sets the job runs in its order: files and link, then checks, then reloads', () => {
    // As the engine turns them into operations: a file to remove that isn't there drops out.
    const asRun = (operations: PlannedOperation[], present: ReadonlySet<string>): ServerOperation[] =>
      operations.flatMap((op): ServerOperation[] => {
        if (op.kind === 'packages') return [op];
        if (op.kind === 'command') return [{ ...op, sudo: true }];
        const before = present.has(op.path) ? 'old\n' : null;
        if (before === null && op.body === null) return [];
        const after = op.body === null ? null : stampHeader(op.path, op.body, null);
        return [{ ...op, before, beforeHash: before && 'a'.repeat(64), after, diff: '', drift: null }];
      });
    const OLD = `/etc/php/8.2/fpm/pool.d/${name}.conf`;
    const everything = new Set([AVAILABLE, POOL, OLD]);
    const shown = live([...everything].map((path): [string, string] => [path, 'old\n']));
    expect(() => checkOperations(asRun(plan('apply').operations, new Set()))).not.toThrow();
    expect(() =>
      checkOperations(asRun(plan('apply', environment(), shown).operations, everything)),
    ).not.toThrow();
    expect(() =>
      checkOperations(asRun(plan('remove', environment(), shown).operations, everything)),
    ).not.toThrow();
  });

  it('keeps the TLS block once a certificate is in place, and only for letsencrypt', async () => {
    const tls = renderSite({
      path: '/var/www/shop',
      site: { ...SITE, tls: 'letsencrypt' },
      php: '8.3',
      appUser: 'deploy',
      tls: true,
    });
    const nginx = tls.find((file) => file.path === AVAILABLE)?.body ?? '';
    expect(nginx).toContain(`ssl_certificate /etc/letsencrypt/live/${name}/fullchain.pem;`);
    expect(nginx).toContain('return 301 https://$host$request_uri;');
    await expect(golden(nginx)).toMatchFileSnapshot('golden/site-tls.conf.golden');

    const secured = live([[AVAILABLE, stampHeader(AVAILABLE, nginx, null)]]);
    const letsencrypt = environment({ site: { tls: 'letsencrypt' } });
    expect(bodyOf(plan('apply', letsencrypt, secured).operations, AVAILABLE)).toBe(nginx);
    // Not issued yet: plain HTTP, with the ACME folder certbot's first issue needs.
    expect(bodyOf(plan('apply', letsencrypt).operations, AVAILABLE)).not.toContain('ssl_certificate');
    expect(bodyOf(plan('apply', environment(), secured).operations, AVAILABLE)).not.toContain(
      'ssl_certificate',
    );
  });

  it('moves the pool to the site’s PHP version, removing the old one', () => {
    const OLD = `/etc/php/8.2/fpm/pool.d/${name}.conf`;
    const { operations } = plan('apply', environment(), live([[OLD, '[old]\n']]));
    expect(files(operations).map((op) => [op.path, op.body === null])).toEqual([
      [AVAILABLE, false],
      [POOL, false],
      [OLD, true],
    ]);
    // The new pool first, then nginx onto its socket, then the old pool: no moment without a pool behind nginx.
    expect(argvs(operations).slice(2)).toEqual([
      ['nginx', '-t'],
      ['php-fpm8.3', '-t'],
      ['php-fpm8.2', '-t'],
      ['systemctl', 'reload', 'php8.3-fpm'],
      ['systemctl', 'reload', 'nginx'],
      ['systemctl', 'reload', 'php8.2-fpm'],
    ]);
  });

  it('never puts two pools on one socket, moving either way (review of #290)', () => {
    // Each version's master binds its own socket, so one never finds the other listening and exits.
    const socket = (php: string) =>
      /listen = (.+)\n/.exec(
        renderSite({ path: '/var/www/shop', site: SITE, php, appUser: 'deploy', tls: false })[1]?.body ?? '',
      )?.[1];
    expect(socket('8.3')).not.toBe(socket('8.2'));
    const back = plan('apply', environment({ site: { php: '8.2' } }), live([[POOL, '[new]\n']]));
    expect(bodyOf(back.operations, AVAILABLE)).toContain(`fastcgi_pass unix:${socket('8.2')};`);
    // A revert replays the same reloads over the restored files: 8.2 drops its pool, nginx goes back, 8.3 comes back.
    expect(argvs(back.operations).slice(-3)).toEqual([
      ['systemctl', 'reload', 'php8.2-fpm'],
      ['systemctl', 'reload', 'nginx'],
      ['systemctl', 'reload', 'php8.3-fpm'],
    ]);
  });

  it('removes only this environment’s site: its link, nginx file and pools', () => {
    const blog = managedName('/var/www/blog');
    const others = live([
      [AVAILABLE, 'server {}\n'],
      [POOL, '[shop]\n'],
      [`/etc/nginx/sites-available/${blog}.conf`, 'server {}\n'],
      [`/etc/php/8.3/fpm/pool.d/${blog}.conf`, '[blog]\n'],
    ]);
    const { riskClass, operations } = plan('remove', environment(), others);
    expect(riskClass).toBe('destructive');
    expect(argvs(operations)[0]).toEqual(['rm', '-f', '--', ENABLED]);
    expect(files(operations).map((op) => [op.path, op.body])).toEqual([
      [AVAILABLE, null],
      [POOL, null],
    ]);
    // nginx stops sending to the site before its pools go.
    expect(argvs(operations).slice(1)).toEqual([
      ['nginx', '-t'],
      ['php-fpm8.3', '-t'],
      ['systemctl', 'reload', 'nginx'],
      ['systemctl', 'reload', 'php8.3-fpm'],
    ]);
    // Its `site` already gone from the project file, the site whose header names this environment still comes off.
    const ours = new Map(others);
    ours.set(AVAILABLE, {
      kind: 'file',
      text: stampHeader(AVAILABLE, 'server {}\n', { project: 'Shop', environmentKey: 'staging' }),
      hash: 'h',
    });
    const gone = plan('remove', environment({ site: null }), ours);
    expect(files(gone.operations).map((op) => op.path)).toEqual([AVAILABLE, POOL]);
    expect(() => plan('remove', environment({ site: null }), others)).toThrow(
      expect.objectContaining({ data: { reason: 'noSite' } }),
    );
  });

  it('refuses a site another Project environment claims: its file, or one of its domains (review of #290)', () => {
    const theirs = live([
      [AVAILABLE, stampHeader(AVAILABLE, 'server {}\n', { project: 'Blog', environmentKey: 'staging' })],
    ]);
    for (const action of ['apply', 'remove'] as const)
      expect(() => plan(action, environment(), theirs)).toThrow(
        expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field: 'path' } }),
      );
    const ours = live([
      [AVAILABLE, stampHeader(AVAILABLE, 'server {}\n', { project: 'Shop', environmentKey: 'staging' })],
    ]);
    expect(() => plan('apply', environment(), ours)).not.toThrow();
    const blog = `/etc/nginx/sites-available/${managedName('/var/www/blog')}.conf`;
    const served = live([
      [blog, '# x\nserver {\n    server_name blog.example.com www.shop.example.com;\n}\n'],
    ]);
    expect(() => plan('apply', environment(), served)).toThrow(
      expect.objectContaining({ data: { reason: 'unsafeValue', field: 'site.domains.1' } }),
    );
  });

  it('refuses an environment without a site, and a Server without nginx or the site’s PHP-FPM', () => {
    expect(() => site.reads(request('apply'), environment({ site: null }))).toThrow(
      expect.objectContaining({ data: { reason: 'noSite' } }),
    );
    const stopped = { ...probe, php: probe.php.map((p) => ({ ...p, fpm: 'inactive' as const })) };
    expect(() => plan('apply', environment(), new Map(), { probe: stopped })).toThrow(
      /php8\.3-fpm is installed but not running/,
    );
    expect(() => plan('apply', environment(), new Map(), { probe: stopped })).toThrow(
      expect.objectContaining({ data: { reason: 'toolMissing' } }),
    );
    const noNginx = { ...probe, tools: { ...probe.tools, nginx: null } };
    expect(() => plan('apply', environment(), new Map(), { probe: noNginx })).toThrow(
      expect.objectContaining({ data: { reason: 'toolMissing' } }),
    );
    expect(() => plan('apply', environment({ site: { php: '8.4' } }))).toThrow(
      expect.objectContaining({ data: { reason: 'toolMissing' } }),
    );
  });

  it('uses the site’s PHP version, else the recipe’s, else the Server’s CLI default', () => {
    const pools = (env: LinkedEnvironment) => files(plan('apply', env).operations).map((op) => op.path);
    expect(pools(environment({ site: { php: '8.2' } }))).toContain(`/etc/php/8.2/fpm/pool.d/${name}.conf`);
    const bare = environment();
    bare.section = { ...bare.section, recipe: { ...bare.section.recipe, php: undefined } };
    expect(pools(bare)).toContain(POOL);
  });

  it('runs the app as the deploy path’s owner: never root, and warns when that user has sudo', () => {
    const env = environment();
    expect(() => appUserOf('root', false, server, env, 'sudo')).toThrow(
      expect.objectContaining({ data: { reason: 'appUserRoot' } }),
    );
    // The SSH user with passwordless sudo, or another owner sudo lets run anything as root.
    expect(appUserOf('deploy', false, server, env, 'sudo')).toEqual({
      user: 'deploy',
      warning: 'appUserSudo',
    });
    expect(appUserOf('www-app', true, server, env, 'root')).toEqual({
      user: 'www-app',
      warning: 'appUserSudo',
    });
    expect(appUserOf('www-app', false, server, env, 'sudo')).toEqual({ user: 'www-app', warning: null });
  });
});

describe('what the site’s files refuse (§4.2)', () => {
  const refused = (field: string, run: () => unknown) => {
    let caught: unknown;
    try {
      run();
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field } });
    return caught as Error;
  };

  it.each([
    'shop.example.com;',
    'shop.example.com {',
    'shop}.example.com',
    'shop.example.com\nlisten 8080',
    '"shop.example.com"',
    "shop'.example.com",
    'shop example.com',
    'Shop.Example.com',
    '*.example.com',
    'localhost',
  ])('refuses the domain %j, naming the field and never the value', (domain) => {
    const error = refused('site.domains.1', () =>
      plan('apply', environment({ site: { domains: ['ok.example.com', domain] } })),
    );
    expect(error.message).not.toContain(domain);
  });

  it.each([
    '/var/www/shop;',
    '/var/www/{shop}',
    '/var/www/shop\nroot /',
    '/var/www/"shop"',
    "/var/www/shop'",
    '/var/www/my shop',
    '/var/www/../etc',
    'var/www/shop',
  ])('refuses the deploy path %j', (path) => {
    refused('path', () => plan('apply', environment({ path })));
  });

  it.each(['64m;', '0m', '64M', '64', '12345m', '64m\n'])('refuses the body size %j', (size) => {
    refused('site.clientMaxBodySize', () =>
      plan('apply', environment({ site: { clientMaxBodySize: size } })),
    );
  });

  it.each(['8.3;', '8', '8.3\n', 'latest'])('refuses the PHP version %j', (php) => {
    refused('site.php', () => plan('apply', environment({ site: { php } })));
  });

  it.each(['deploy;', 'Deploy', 'de ploy', 'deploy\nuser = root', '-deploy', 'www-data', 'nobody'])(
    'refuses the app user %j',
    (appUser) => {
      refused('appUser', () => plan('apply', environment(), new Map(), { appUser }));
    },
  );
});
