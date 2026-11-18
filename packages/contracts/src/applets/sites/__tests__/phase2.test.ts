import { describe, expect, it } from 'vitest';

import { CORE_METHODS, NON_PORTABLE_SETTINGS, parseSettingValue } from '#contracts/index';
import { SiteProcessPatchesSchema } from '../methods';
import {
  isRecipeProgram,
  MAX_RECIPE_SECTION_BYTES,
  RecipeProcessKeySchema,
  SiteCommandSchema,
  SitesProjectSectionSchema,
} from '../recipe';
import { ServiceEnvLineSchema, SiteServicesSchema } from '../services';
import { APP_LOG, ProcessKeySchema, SITE_CHECK_IDS, SiteCheckSchema, SiteSchema } from '../sites';

// Local sites design §4.3, §7.2, §8 and §10 (WP 13.6, 2.28.0): the project file's `sites` section, the recipe,
// services and check-fix methods, and the router settings. The section is committed, so anyone who can change the
// repository wrote it: these bounds hold before the core reads, shows or asks to run any of it.

const designExample = {
  php: '^8.3',
  node: '^22',
  docroot: 'public',
  processes: {
    web: { run: ['{php}', 'artisan', 'serve', '--host=127.0.0.1', '--port={port}'], port: true },
    vite: { run: ['{pm}', 'run', 'dev', '--', '--port={port}', '--strictPort'], port: true },
    horizon: { run: ['{php}', 'artisan', 'horizon'], start: 'manual' },
    queue: null,
  },
  services: { compose: 'compose.yaml', start: ['mysql', 'redis', 'mailpit'] },
  branch: {
    database: 'seed',
    setup: [['{php}', 'artisan', 'storage:link']],
    build: [['{pm}', 'run', 'build']],
    env: { MAIL_MAILER: 'smtp', QUEUE_CONNECTION: 'sync' },
  },
};

const section = (patch: Record<string, unknown>) => SitesProjectSectionSchema.safeParse(patch);

describe('the project file’s sites section', () => {
  it('parses the design’s example, and keeps keys this version doesn’t know', () => {
    const parsed = SitesProjectSectionSchema.parse({ ...designExample, later: { x: 1 } });
    expect(parsed).toMatchObject(designExample);
    expect(parsed).toHaveProperty('later', { x: 1 });
  });

  it('refuses a command a committed file must not run', () => {
    for (const run of [['-x'], ['php', 'a\0b'], ['/usr/bin/php'], ['../bin/serve'], ['bin/../../x'], []])
      expect(section({ processes: { web: { run } } }).success, JSON.stringify(run)).toBe(false);
    expect(section({ branch: { setup: [['--help']] } }).success).toBe(false);
  });

  it('refuses more than 16 processes, and bad process keys', () => {
    const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`p${i}`, { run: ['php'] }]));
    expect(section({ processes: many }).success).toBe(false);
    expect(section({ processes: { Web: { run: ['php'] } } }).success).toBe(false);
    expect(section({ processes: { web: { run: ['php'], start: 'later' } } }).success).toBe(false);
  });

  it('keeps docroot and the compose file inside the site folder', () => {
    for (const path of ['../x', '/srv/app', 'C:\\app', 'public/../../x', ''])
      expect(section({ docroot: path }).success, path).toBe(false);
    expect(section({ services: { compose: '../compose.yaml' } }).success).toBe(false);
    expect(section({ docroot: 'web/public' }).success).toBe(true);
  });

  it('takes version constraints only', () => {
    for (const php of ['^8.3', '~8.2.0', '>=8.1 <8.4', '8.2.*', '^8.2 || ^8.3'])
      expect(section({ php }).success, php).toBe(true);
    for (const php of ['8.3; rm -rf /', 'latest', 'x'.repeat(65)])
      expect(section({ php }).success, php).toBe(false);
  });

  it('takes Compose service names only, at most 32', () => {
    expect(section({ services: { start: ['a b'] } }).success).toBe(false);
    expect(section({ services: { start: ['-d'] } }).success).toBe(false);
    expect(section({ services: { start: Array.from({ length: 33 }, (_, i) => `s${i}`) } }).success).toBe(
      false,
    );
  });

  it('refuses the file’s forbidden keys at any depth, and secret or run-owned branch env keys', () => {
    expect(section({ processes: { web: { run: ['php'], password: 'x' } } }).success).toBe(false);
    expect(section({ services: { Token: 'x' } }).success).toBe(false);
    for (const key of ['MAIL_PASSWORD', 'STRIPE_SECRET', 'DB_DATABASE', 'APP_URL', 'lower'])
      expect(section({ branch: { env: { [key]: 'x' } } }).success, key).toBe(false);
    expect(section({ branch: { env: { MAIL_MAILER: 'a\nb' } } }).success).toBe(false);
  });
});

describe('the review of #256', () => {
  it('caps the section at 64 KiB in UTF-8, keys this version doesn’t know included', () => {
    expect(MAX_RECIPE_SECTION_BYTES).toBe(64 * 1024);
    expect(section({ later: 'x'.repeat(1000) }).success).toBe(true);
    expect(section({ later: 'x'.repeat(64 * 1024) }).success).toBe(false);
    expect(section({ later: '€'.repeat(22_000) }).success).toBe(false); // 66,000 bytes, 22,000 characters
    expect(section({ processes: { web: { run: ['php'], note: 'x'.repeat(70_000) } } }).success).toBe(false);
    expect(section({ branch: { later: Array(5000).fill('xxxxxxxxxxxx') } }).success).toBe(false);
  });

  it('keeps the Laravel log’s and the fix tasks’ process keys for them', () => {
    for (const key of ['app', 'task-vendor', 'task-packages', 'task-x'])
      expect(RecipeProcessKeySchema.safeParse(key).success, key).toBe(false);
    for (const key of ['web', 'tasks', 'application', 'horizon'])
      expect(RecipeProcessKeySchema.safeParse(key).success, key).toBe(true);
    expect(section({ processes: { app: { run: ['php'] } } }).success).toBe(false);
    expect(section({ processes: { 'task-vendor': { run: ['php'] } } }).success).toBe(false);
    expect(SiteProcessPatchesSchema.safeParse({ app: { run: ['php', 'x.php'] } }).success).toBe(false);
    expect(SiteProcessPatchesSchema.safeParse({ 'task-packages': { run: ['npm', 'ci'] } }).success).toBe(
      false,
    );
    // Switching a process off or on carries no command.
    expect(SiteProcessPatchesSchema.safeParse({ app: { enabled: true } }).success).toBe(true);
  });

  it('takes a compose file only as a relative .yml or .yaml path', () => {
    for (const compose of ['compose.yaml', 'compose.yml', 'docker/compose.prod.YAML'])
      expect(section({ services: { compose } }).success, compose).toBe(true);
    for (const compose of [
      '.env',
      'compose.json',
      'compose.yaml.bak',
      '../compose.yaml',
      '/srv/compose.yaml',
    ])
      expect(section({ services: { compose } }).success, compose).toBe(false);
  });

  it('never carries a secret value in a generated service’s env lines', () => {
    expect(ServiceEnvLineSchema.safeParse({ key: 'DB_PASSWORD', value: '' }).success).toBe(true);
    expect(ServiceEnvLineSchema.safeParse({ key: 'DB_PORT', value: '3306' }).success).toBe(true);
    for (const key of ['DB_PASSWORD', 'APP_KEY', 'REDIS_PASS'])
      expect(ServiceEnvLineSchema.safeParse({ key, value: 'hunter2' }).success, key).toBe(false);
  });

  it('bounds the site id of the methods 2.28.0 adds at 64 characters', () => {
    const long = 's'.repeat(65);
    const bounded = {
      'sites.recipe.get': {},
      'sites.recipe.suggest': {},
      'sites.recipe.save': { section: {} },
      'sites.services.list': {},
      'sites.services.start': {},
      'sites.services.stop': {},
      'sites.services.add': { kinds: ['redis'] },
      'sites.services.logs': { service: 'redis' },
      'sites.fixCheck': { action: 'copyEnvExample' },
    } as const;
    for (const [name, rest] of Object.entries(bounded)) {
      const params = CORE_METHODS[name as keyof typeof bounded].params;
      expect(params.safeParse({ siteId: 's1', ...rest }).success, name).toBe(true);
      expect(params.safeParse({ siteId: long, ...rest }).success, name).toBe(false);
      expect(params.safeParse({ siteId: '', ...rest }).success, name).toBe(false);
    }
  });
});

describe('recipe commands', () => {
  it('start with {php}, {pm}, a program name or a relative path inside the checkout', () => {
    for (const program of ['{php}', '{pm}', 'php', 'composer', 'vendor/bin/sail', './serve.sh', 'node22'])
      expect(isRecipeProgram(program), program).toBe(true);
    for (const program of ['-x', '/bin/sh', '../x', 'a/../../b', '{port}', 'C:\\x.exe', ''])
      expect(isRecipeProgram(program), program).toBe(false);
    expect(SiteCommandSchema.safeParse(['{php}', 'artisan', 'serve', '--port={port}']).success).toBe(true);
  });

  it('can be a personal process in sites.update, which never takes another key', () => {
    expect(
      SiteProcessPatchesSchema.safeParse({ reverb: { run: ['{php}', 'artisan', 'reverb:start'] } }).success,
    ).toBe(true);
    expect(SiteProcessPatchesSchema.safeParse({ reverb: { run: null, port: true } }).success).toBe(true);
    expect(SiteProcessPatchesSchema.safeParse({ reverb: { run: ['-x'] } }).success).toBe(false);
    expect(SiteProcessPatchesSchema.safeParse({ reverb: { argv: ['sh'] } }).success).toBe(false);
  });
});

describe('the Phase 2 methods', () => {
  it('adds the recipe, services and check-fix methods', () => {
    for (const name of [
      'sites.recipe.get',
      'sites.recipe.suggest',
      'sites.recipe.save',
      'sites.services.list',
      'sites.services.start',
      'sites.services.stop',
      'sites.services.add',
      'sites.services.logs',
      'sites.fixCheck',
    ])
      expect(CORE_METHODS, name).toHaveProperty([name]);
  });

  it('adds services of known kinds only, once each', () => {
    const add = CORE_METHODS['sites.services.add'].params;
    expect(add.safeParse({ siteId: 's1', kinds: ['mysql', 'mailpit'] }).success).toBe(true);
    expect(add.safeParse({ siteId: 's1', kinds: [] }).success).toBe(false);
    expect(add.safeParse({ siteId: 's1', kinds: ['mysql', 'mysql'] }).success).toBe(false);
    expect(add.safeParse({ siteId: 's1', kinds: ['mongo'] }).success).toBe(false);
  });

  it('starts services on the LAN only when the caller says so, by name', () => {
    const start = CORE_METHODS['sites.services.start'].params;
    expect(start.safeParse({ siteId: 's1', services: ['mysql'], allowLan: true }).success).toBe(true);
    expect(start.safeParse({ siteId: 's1', allowLan: false }).success).toBe(false);
    expect(start.safeParse({ siteId: 's1', services: ['my sql'] }).success).toBe(false);
    const logs = CORE_METHODS['sites.services.logs'].params;
    expect(logs.safeParse({ siteId: 's1', service: 'mysql', tail: 2000 }).success).toBe(true);
    for (const tail of [0, 2001, 1.5])
      expect(logs.safeParse({ siteId: 's1', service: 'mysql', tail }).success, String(tail)).toBe(false);
  });

  it('caps a services answer', () => {
    const service = {
      name: 'mysql',
      image: 'mysql:8.4',
      state: 'running',
      health: null,
      ports: [{ hostIp: '127.0.0.1', published: 3306, target: 3306, loopback: true }],
      wanted: true,
      startedHere: false,
    };
    const answer = {
      runtime: { tool: 'docker', state: 'ready', version: '27.3.1' },
      source: { kind: 'project', file: 'compose.yaml', sail: false },
      services: [service],
      loopbackOnly: 'enforced',
    };
    expect(SiteServicesSchema.safeParse(answer).success).toBe(true);
    expect(SiteServicesSchema.safeParse({ ...answer, services: Array(65).fill(service) }).success).toBe(
      false,
    );
  });

  it('fixes with one of three actions, and runs the migrations rung only when asked', () => {
    const fix = CORE_METHODS['sites.fixCheck'].params;
    expect(fix.safeParse({ siteId: 's1', action: 'composerInstall' }).success).toBe(true);
    expect(fix.safeParse({ siteId: 's1', action: 'keyGenerate' }).success).toBe(false);
    const checks = CORE_METHODS['sites.checks'].params;
    expect(checks.parse({ siteId: 's1' })).toEqual({ siteId: 's1' });
    expect(checks.parse({ siteId: 's1', migrations: true })).toEqual({ siteId: 's1', migrations: true });
  });

  it('orders the checks as the health ladder', () => {
    expect(SITE_CHECK_IDS).toEqual([
      'folder',
      'windowsPath',
      'php',
      'node',
      'vendor',
      'nodeModules',
      'env',
      'appKey',
      'appUrl',
      'trustProxies', // Phase 3 (2.32.0)
      'port',
      'router',
      'localhostNames',
      'database',
      'migrations',
      'processes',
    ]);
    const row = { id: 'vendor', process: null, state: 'problem', problem: 'vendorMissing', values: {} };
    expect(SiteCheckSchema.safeParse({ ...row, action: 'composerInstall' }).success).toBe(true);
    expect(SiteCheckSchema.safeParse(row).success).toBe(false);
  });

  it('names the Laravel log with a reserved process key', () => {
    expect(APP_LOG).toBe('app');
    expect(ProcessKeySchema.safeParse(APP_LOG).success).toBe(true);
  });

  it('gives a site its direct URL and its recipe state', () => {
    const site = SiteSchema.shape;
    expect(site.directUrl.safeParse(null).success).toBe(true);
    expect(site.recipe.safeParse({ state: 'ok', approval: 'needed' }).success).toBe(true);
    expect(site.recipe.safeParse({ state: 'ok', approval: 'maybe' }).success).toBe(false);
  });
});

describe('the Phase 2 settings', () => {
  it('puts the router on 8180 by default, anywhere from 80', () => {
    expect(parseSettingValue('sites.routerPort', 8180)).toBe(8180);
    expect(parseSettingValue('sites.routerPort', 80)).toBe(80);
    for (const port of [79, 65_536, 8180.5])
      expect(() => parseSettingValue('sites.routerPort', port), String(port)).toThrow();
  });

  it('picks the container runtime, and never carries the worktrees folder to another machine', () => {
    expect(parseSettingValue('sites.containerRuntime', 'podman')).toBe('podman');
    expect(() => parseSettingValue('sites.containerRuntime', 'nerdctl')).toThrow();
    expect(NON_PORTABLE_SETTINGS).toContain('sites.worktreesFolder');
  });
});
