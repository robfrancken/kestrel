import { describe, expect, it } from 'vitest';

import { FORBIDDEN_FILE_KEYS, ProjectFileSchema, keyPathsNamed } from '#contracts/projects';
import {
  DeployCommandSchema,
  DeployEnvironmentSettingsSchema,
  DeployPathSchema,
  DeployProjectSectionSchema,
  DeployRecipeSchema,
  DeployRefSchema,
  DeployReleaseIdSchema,
  DeploySharedPathSchema,
  isDeployRepository,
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
    expect(parsed.environments['production']?.['site']).toEqual({ domains: ['shop.example.com'] });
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
