import { describe, expect, it } from 'vitest';

import { FORBIDDEN_FILE_KEYS, ProjectFileSchema, keyPathsNamed } from '#contracts/projects';
import {
  DeployCommandSchema,
  DeployCronCommandSchema,
  DeployCronScheduleSchema,
  DeployDomainSchema,
  DeployEnvironmentSettingsSchema,
  DeployPathSchema,
  DeployProjectSectionSchema,
  DeployRecipeSchema,
  DeployRefSchema,
  DeployReleaseIdSchema,
  DeploySharedPathSchema,
  DeployWorkerCommandSchema,
  isDeployRepository,
  SUPERVISOR_COMMENT_PATTERN,
} from '../recipe';

// Deploy applet design §3.2: the project file's `deploy` key.

const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('the deploy recipe', () => {
  it('fills the defaults of §3.2', () => {
    expect(DeployRecipeSchema.parse({})).toEqual({
      strategy: 'releases',
      keepReleases: 5,
      shared: ['.env', 'storage'],
      build: [],
      beforeSwitch: [],
      afterSwitch: [],
      healthCheck: null,
      timeoutMinutes: 30,
      steps: [],
    });
    expect(
      DeployRecipeSchema.parse({ healthCheck: { url: 'https://shop.example.com/up' } }).healthCheck,
    ).toEqual({
      url: 'https://shop.example.com/up',
      expectStatus: 200,
      timeoutSeconds: 30,
    });
  });

  it("parses the spec's example and keeps keys it doesn't know", () => {
    const section = {
      recipe: {
        strategy: 'releases',
        repository: 'git@github.com:acme/shop.git',
        php: '8.3',
        keepReleases: 5,
        shared: ['.env', 'storage'],
        build: [
          'composer install --no-dev --prefer-dist --no-interaction --optimize-autoloader',
          'npm ci && npm run build',
        ],
        migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
        beforeSwitch: ['php artisan optimize'],
        afterSwitch: ['php artisan queue:restart'],
        healthCheck: { url: 'https://shop.example.com/up', expectStatus: 200, timeoutSeconds: 30 },
        timeoutMinutes: 30,
        later: { anything: true },
      },
      environments: {
        staging: { path: '/var/www/shop-staging', branch: 'develop' },
        production: { path: '/var/www/shop', branch: 'main', site: { domains: ['shop.example.com'] } },
      },
      servers: ['web-1'],
    };
    const parsed = DeployProjectSectionSchema.parse(section);
    expect(parsed.recipe['later']).toEqual({ anything: true });
    expect(parsed['servers']).toEqual(['web-1']);
    // Phase 2 validates `site` (deploy Phase 2 plan §5.1), filling its defaults.
    expect(parsed.environments['production']?.['site']).toEqual({
      domains: ['shop.example.com'],
      tls: 'none',
      clientMaxBodySize: '64m',
    });
    // The whole project file still validates: no forbidden key anywhere in it.
    const file = {
      version: 1,
      environments: [{ key: 'production', name: 'Production', tag: 'production' }],
      deploy: section,
    };
    expect(ProjectFileSchema.safeParse(file).success).toBe(true);
    expect(keyPathsNamed(section, FORBIDDEN_FILE_KEYS)).toEqual([]);
  });

  it('needs a step for the script strategy, and takes `migrate: null` to turn migrations off', () => {
    expect(ok(DeployRecipeSchema, { strategy: 'script' })).toBe(false);
    expect(
      ok(DeployRecipeSchema, { strategy: 'script', steps: ['git pull', 'php artisan migrate --force'] }),
    ).toBe(true);
    expect(DeployRecipeSchema.parse({ migrate: null }).migrate).toBeNull();
    expect(ok(DeployRecipeSchema, { migrate: { run: 'php artisan migrate', preview: 'flyway' } })).toBe(
      false,
    );
  });

  // 2.65.0 (ROADMAP Planned): migration previews beyond Laravel's pretend mode.
  it('previews a Symfony app’s Doctrine migrations and Prisma’s, besides Laravel’s', () => {
    for (const [run, preview] of [
      ['php artisan migrate --force', 'laravel'],
      ['php bin/console doctrine:migrations:migrate --no-interaction', 'doctrine'],
      ['npx prisma migrate deploy', 'prisma'],
      ['./migrate.sh', 'none'],
    ])
      expect(ok(DeployRecipeSchema, { migrate: { run, preview } }), preview).toBe(true);
    // Rails has no preview yet: its migrations run without one.
    expect(ok(DeployRecipeSchema, { migrate: { run: 'bin/rails db:migrate', preview: 'rails' } })).toBe(
      false,
    );
  });

  it('bounds keepReleases, timeoutMinutes, PHP versions and the health check', () => {
    expect(ok(DeployRecipeSchema, { keepReleases: 1 })).toBe(false);
    expect(ok(DeployRecipeSchema, { keepReleases: 51 })).toBe(false);
    expect(ok(DeployRecipeSchema, { timeoutMinutes: 0 })).toBe(false);
    expect(ok(DeployRecipeSchema, { timeoutMinutes: 241 })).toBe(false);
    expect(ok(DeployRecipeSchema, { php: '8' })).toBe(false);
    expect(ok(DeployRecipeSchema, { php: '8.3; rm -rf /' })).toBe(false);
    for (const url of [
      'ftp://x.example/up',
      'https://user:pw@shop.example.com/up',
      'https://me@shop.example.com/',
      '/up',
    ])
      expect(ok(DeployRecipeSchema, { healthCheck: { url } }), url).toBe(false);
    expect(
      ok(DeployRecipeSchema, { healthCheck: { url: 'http://a.deploy.test:8080/up', timeoutSeconds: 301 } }),
    ).toBe(false);
  });

  it('keeps each command line one line of text', () => {
    expect(ok(DeployCommandSchema, "'; rm -rf / #")).toBe(true); // quoting is the script builder's job
    for (const line of ['', '   ', 'a\nb', 'a\rb', 'a\u0000b', 'a\tb', 'x'.repeat(2001)])
      expect(ok(DeployCommandSchema, line), JSON.stringify(line)).toBe(false);
    expect(ok(DeployRecipeSchema, { build: Array(101).fill('true') })).toBe(false);
  });

  it('accepts server paths of two or more plain segments, and nothing else', () => {
    for (const path of ['/var/www/shop', '/srv/deploy/t-1', '/home/forge/shop.example.com'])
      expect(ok(DeployPathSchema, path), path).toBe(true);
    for (const path of [
      '/var',
      'var/www',
      '/var/www/',
      '/var//www',
      '/var/www/../etc',
      '/var/./www',
      '/var/www shop',
      '/var/$HOME',
      '~/www',
    ])
      expect(ok(DeployPathSchema, path), path).toBe(false);
  });

  it("accepts git refs by check-ref-format's rules and refuses options, ranges and refspecs", () => {
    for (const ref of [
      'main',
      'feature/checkout',
      'v1.2.3',
      'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2',
      'release-1_2',
    ])
      expect(ok(DeployRefSchema, ref), ref).toBe(true);
    for (const ref of [
      '-x',
      '--upload-pack=x',
      '+refs/pull/1/head:refs/heads/main',
      'main..dev',
      'main@{1}',
      '@',
      'HEAD~1',
      'main^',
      'feat*',
      'a b',
      'a\tb',
      '/main',
      'main/',
      'main.',
      'a//b',
      '.hidden/x',
      'x.lock',
      'refs/x.lock/y',
      '',
      'x'.repeat(256),
    ])
      expect(ok(DeployRefSchema, ref), ref).toBe(false);
  });

  it('accepts the repository forms of §3.2', () => {
    for (const repository of [
      'git@github.com:acme/shop.git',
      'ssh://git@github.com/acme/shop.git',
      'ssh://git@git.example.com:2222/acme/shop.git',
      'https://github.com/acme/shop.git',
      '/srv/git/app.git',
    ])
      expect(isDeployRepository(repository), repository).toBe(true);
    for (const repository of [
      'https://user:token@github.com/acme/shop.git',
      'https://user@github.com/acme/shop.git',
      'ssh://git:pw@github.com/acme/shop.git',
      'ext::sh -c id',
      'ext::sh',
      'file:///srv/git/app.git',
      'http://github.com/acme/shop.git',
      '-oProxyCommand=id@x:y',
      'ssh://-oProxyCommand=id/x',
      'git@github.com:acme/shop.git --upload-pack=id',
      '/srv/git/../app.git',
      'relative/path.git',
    ])
      expect(isDeployRepository(repository), repository).toBe(false);
  });

  it('keeps shared paths inside the release', () => {
    for (const path of ['.env', 'storage', 'public/uploads', 'bootstrap/cache'])
      expect(ok(DeploySharedPathSchema, path), path).toBe(true);
    for (const path of ['/etc', '../x', 'a/../b', '.', 'a//b', 'a b', 'storage/', '-rf', 'storage/-x'])
      expect(ok(DeploySharedPathSchema, path), path).toBe(false);
  });

  it('validates environments: a path, a branch, and only the overridable keys', () => {
    expect(ok(DeployEnvironmentSettingsSchema, { branch: 'main' })).toBe(false);
    expect(
      ok(DeployEnvironmentSettingsSchema, { path: '/var/www/shop', overrides: { build: ['npm ci'] } }),
    ).toBe(true);
    expect(
      ok(DeployEnvironmentSettingsSchema, { path: '/var/www/shop', overrides: { strategy: 'script' } }),
    ).toBe(false);
    expect(
      ok(DeployProjectSectionSchema, { recipe: {}, environments: { Production: { path: '/var/www/shop' } } }),
    ).toBe(false);
  });

  it('names releases by UTC time and a short SHA', () => {
    expect(ok(DeployReleaseIdSchema, '20261020-104212-a1b2c3d')).toBe(true);
    for (const id of ['current', '20261020-104212', '../20261020-104212-a1b2c3d', '20261020-104212-A1B2C3D'])
      expect(ok(DeployReleaseIdSchema, id), id).toBe(false);
  });
});

// Deploy Phase 2 plan §5.1 and §4.2: the environment keys the Server page renders, checked as the renderer checks them.
describe('the Phase 2 environment keys', () => {
  const env = (patch: Record<string, unknown>) => ({ path: '/var/www/shop', ...patch });
  const worker = (command: string) => env({ workers: [{ name: 'queue', command }] });
  const cron = (schedule: string, command = 'php artisan report') =>
    env({ cron: [{ name: 'report', schedule, command }] });

  it('accepts several Servers, a site, workers, the scheduler and cron jobs, filling their defaults', () => {
    const parsed = DeployEnvironmentSettingsSchema.parse(
      env({
        servers: [
          { host: 'web-1.example.com', migrate: true },
          { host: '10.0.0.12' },
          { host: '[2001:db8::7]' },
        ],
        site: { domains: ['shop.example.com', 'www.shop.example.com'], php: '8.3' },
        workers: [{ name: 'queue', command: 'php artisan queue:work --queue=high,default --tries=3' }],
        schedule: true,
        cron: [{ name: 'report', schedule: '15 3 * * 1-5', command: 'php artisan report:daily' }],
      }),
    );
    expect(parsed.site).toEqual({
      domains: ['shop.example.com', 'www.shop.example.com'],
      php: '8.3',
      tls: 'none',
      clientMaxBodySize: '64m',
    });
    expect(parsed.workers).toEqual([
      { name: 'queue', command: 'php artisan queue:work --queue=high,default --tries=3', processes: 1 },
    ]);
    expect(parsed.schedule).toBe(true);
    // An environment without them reads back exactly as written: nothing is added on save.
    expect(DeployEnvironmentSettingsSchema.parse(env({}))).toEqual({ path: '/var/www/shop' });
  });

  it('matches Servers by host: unique ignoring case, at most one migrate Server, at most 16', () => {
    expect(
      ok(DeployEnvironmentSettingsSchema, env({ servers: [{ host: 'web-1' }, { host: 'WEB-1' }] })),
    ).toBe(false);
    expect(
      ok(
        DeployEnvironmentSettingsSchema,
        env({
          servers: [
            { host: 'web-1', migrate: true },
            { host: 'web-2', migrate: true },
          ],
        }),
      ),
    ).toBe(false);
    const many = Array.from({ length: 17 }, (_, n) => ({ host: `web-${n}` }));
    expect(ok(DeployEnvironmentSettingsSchema, env({ servers: many }))).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, env({ servers: many.slice(0, 16) }))).toBe(true);
    for (const host of ['', '-oProxyCommand=id', 'web 1', 'user@web-1', 'web-1:22', 'x'.repeat(254)])
      expect(ok(DeployEnvironmentSettingsSchema, env({ servers: [{ host }] })), host).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, env({ servers: [{ host: 'web-1', port: 22 }] }))).toBe(false);
  });

  it('takes lowercase domain names with a dot, and no wildcard', () => {
    for (const domain of ['shop.example.com', 'xn--bcher-kva.example', 'a-b.example.co.uk'])
      expect(ok(DeployDomainSchema, domain), domain).toBe(true);
    for (const domain of [
      'Shop.example.com',
      'localhost',
      '*.example.com',
      '-a.example.com',
      'a-.example.com',
      'a..example.com',
      'example.com.',
      'a b.example.com',
      'shop.example.com;',
      `${'x'.repeat(64)}.example.com`,
      `${'abcdefghi.'.repeat(25)}example.com`,
    ])
      expect(ok(DeployDomainSchema, domain), domain).toBe(false);
    const site = (patch: Record<string, unknown>) =>
      env({ site: { domains: ['shop.example.com'], ...patch } });
    expect(ok(DeployEnvironmentSettingsSchema, site({ domains: [] }))).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, site({ domains: ['a.example.com', 'a.example.com'] }))).toBe(
      false,
    );
    expect(ok(DeployEnvironmentSettingsSchema, site({ tls: 'letsencrypt', clientMaxBodySize: '512k' }))).toBe(
      true,
    );
    for (const size of ['0m', '64', '64mb', '10000m', '64M', '1g'])
      expect(ok(DeployEnvironmentSettingsSchema, site({ clientMaxBodySize: size })), size).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, site({ php: '8' }))).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, site({ root: '/etc' }))).toBe(false);
  });

  // Review focus 1: Supervisor reads ` #` and ` ;` as a comment and expands `%(…)s`; cron reads `%` as a newline. The
  // file would run something other than what main approved, so the schema refuses them, as the renderer does.
  it('refuses a worker command Supervisor would read differently', () => {
    expect(ok(DeployWorkerCommandSchema, 'php artisan queue:work --queue=high,default')).toBe(true);
    expect(ok(DeployWorkerCommandSchema, 'php artisan queue:work --queue=high#fast')).toBe(true);
    for (const command of [
      'php artisan queue:work --queue=high #fast',
      'php artisan horizon ;restart',
      'php artisan horizon --env=%(ENV_HOME)s',
      'php artisan queue:work\t#x',
      'a\nb',
      // Review of #263: Supervisor's configparser treats any Unicode space before ; or # as a comment.
      'php artisan queue:work\u00a0#fast',
      'php artisan queue:work\u2003;x',
      'php artisan queue:work\u3000#x',
      'php artisan queue:work\u0085#x',
    ])
      expect(ok(DeployWorkerCommandSchema, command), command).toBe(false);
    expect(SUPERVISOR_COMMENT_PATTERN.test('a\u2028#b')).toBe(true);
    expect(SUPERVISOR_COMMENT_PATTERN.test('a#b;c')).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, worker('php artisan queue:work --queue=high #fast'))).toBe(
      false,
    );
  });

  it('refuses a cron command with a %, and takes five numeric fields in range', () => {
    expect(ok(DeployCronCommandSchema, 'php artisan report --date=$(date +%F)')).toBe(false);
    expect(ok(DeployCronCommandSchema, 'php artisan report # weekly')).toBe(true);
    expect(ok(DeployEnvironmentSettingsSchema, cron('0 3 * * *', 'date +%F > /tmp/x'))).toBe(false);
    for (const schedule of ['* * * * *', '*/5 * * * *', '0 3 * * 1-5', '15,45 9-17/2 1 1,6 0', '0 0 31 12 7'])
      expect(ok(DeployCronScheduleSchema, schedule), schedule).toBe(true);
    for (const schedule of [
      '* * * *',
      '* * * * * *',
      '60 * * * *',
      '* 24 * * *',
      '* * 0 * *',
      '* * 32 * *',
      '* * * 13 *',
      '* * * * 8',
      '*/0 * * * *',
      '5-1 * * * *',
      '@daily',
      'MON * * * *',
      '* * * * mon',
      '*  * * * *',
      ' * * * * *',
      '* * * * *;id',
      '1,,2 * * * *',
    ])
      expect(ok(DeployCronScheduleSchema, schedule), schedule).toBe(false);
  });

  it('caps workers and cron jobs, and keeps their names unique and safe for a file name', () => {
    const workers = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ name: `w${i}`, command: 'php artisan queue:work' }));
    expect(ok(DeployEnvironmentSettingsSchema, env({ workers: workers(20) }))).toBe(true);
    expect(ok(DeployEnvironmentSettingsSchema, env({ workers: workers(21) }))).toBe(false);
    expect(
      ok(DeployEnvironmentSettingsSchema, env({ workers: [{ name: 'q', command: 'x', processes: 33 }] })),
    ).toBe(false);
    expect(
      ok(DeployEnvironmentSettingsSchema, env({ workers: [{ name: 'q', command: 'x', processes: 0 }] })),
    ).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, env({ workers: [...workers(1), ...workers(1)] }))).toBe(false);
    for (const name of ['Queue', '-q', 'q.1', 'q_1', 'q/1', '', 'q'.repeat(33)])
      expect(ok(DeployEnvironmentSettingsSchema, env({ workers: [{ name, command: 'x' }] })), name).toBe(
        false,
      );
    const jobs = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        name: `j${i}`,
        schedule: '0 * * * *',
        command: 'php artisan x',
      }));
    expect(ok(DeployEnvironmentSettingsSchema, env({ cron: jobs(20) }))).toBe(true);
    expect(ok(DeployEnvironmentSettingsSchema, env({ cron: jobs(21) }))).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, env({ cron: [...jobs(1), ...jobs(1)] }))).toBe(false);
    expect(ok(DeployEnvironmentSettingsSchema, env({ schedule: 'yes' }))).toBe(false);
  });

  it('takes the upload source only with the releases strategy', () => {
    expect(DeployRecipeSchema.parse({ source: 'upload' }).source).toBe('upload');
    expect(DeployRecipeSchema.parse({}).source).toBeUndefined();
    expect(ok(DeployRecipeSchema, { source: 'rsync' })).toBe(false);
    expect(ok(DeployRecipeSchema, { strategy: 'script', steps: ['git pull'], source: 'upload' })).toBe(false);
    expect(ok(DeployRecipeSchema, { strategy: 'script', steps: ['git pull'], source: 'fetch' })).toBe(true);
  });
});
