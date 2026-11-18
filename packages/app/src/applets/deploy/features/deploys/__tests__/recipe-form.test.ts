import type { DeployProjectSection } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { blankEnvironment, blankSmokeCheck, formErrors, fromForm, toForm } from '../composables/recipe-form';

// WP 15.5 (deploy applet design §3.2, §4.1 "Recipe"): the Recipe tab's form and the project file's `deploy` key. Saving
// keeps what the form doesn't edit (unknown keys), and validation is the contract's own
// schema, reported per field.

const section: DeployProjectSection = {
  recipe: {
    strategy: 'releases',
    repository: 'git@github.com:example/shop.git',
    php: '8.3',
    keepReleases: 5,
    shared: ['.env', 'storage'],
    build: ['composer install', 'npm ci && npm run build'],
    migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
    beforeSwitch: ['php artisan optimize'],
    afterSwitch: [],
    healthCheck: { url: 'https://shop.example.com/up', expectStatus: 200, timeoutSeconds: 30 },
    timeoutMinutes: 30,
    steps: [],
    site: { kept: true },
  },
  environments: {
    staging: { path: '/var/www/staging', branch: 'develop', overrides: { afterSwitch: ['echo hi'] } },
  },
  workers: ['kept'],
};

describe('the recipe form', () => {
  it('round-trips a section, keeping keys it does not edit', () => {
    expect(fromForm(toForm(section), section)).toEqual(section);
  });

  it('writes command lists one line each, dropping blank lines', () => {
    const form = toForm(section);
    form.build = 'composer install\n\n  \nnpm ci\n';
    expect(fromForm(form, section).recipe.build).toEqual(['composer install', 'npm ci']);
  });

  it('leaves out a blank repository and PHP, so they default from the detected facts', () => {
    const form = toForm(section);
    form.repository = ' ';
    form.php = '';
    const recipe = fromForm(form, section).recipe;
    expect('repository' in recipe).toBe(false);
    expect('php' in recipe).toBe(false);
  });

  it('turns migrations off with null, and a blank migrate line means the detected default', () => {
    const form = toForm(section);
    form.migrateOn = false;
    expect(fromForm(form, section).recipe.migrate).toBeNull();
    form.migrateOn = true;
    form.migrateRun = '';
    expect('migrate' in fromForm(form, section).recipe).toBe(false);
  });

  it('turns the health check off with null', () => {
    const form = toForm(section);
    form.healthOn = false;
    expect(fromForm(form, section).recipe.healthCheck).toBeNull();
  });

  it('adds an environment and drops an empty branch', () => {
    const form = toForm(section);
    form.environments['production'] = { ...blankEnvironment(), path: '/var/www/shop' };
    expect(fromForm(form, section).environments['production']).toEqual({ path: '/var/www/shop' });
  });

  it('removes an environment whose path is cleared, when it was not in the file', () => {
    const form = toForm(section);
    form.environments['production'] = blankEnvironment();
    expect(fromForm(form, section).environments['production']).toBeUndefined();
  });
});

describe('validation', () => {
  it('passes a valid recipe', () => {
    expect(formErrors(toForm(section), section)).toEqual({});
  });

  it('names each field the contract refuses', () => {
    const form = toForm(section);
    form.repository = 'ext::sh -c touch% /tmp/x';
    form.php = 'eight';
    form.keepReleases = '1';
    form.healthUrl = 'ftp://shop';
    form.environments['staging'] = { ...blankEnvironment(), path: 'relative/path', branch: '..bad' };
    expect(Object.keys(formErrors(form, section)).sort()).toEqual([
      'environments.staging.branch',
      'environments.staging.path',
      'healthUrl',
      'keepReleases',
      'php',
      'repository',
    ]);
  });

  it('needs a step for the script strategy', () => {
    const form = toForm(section);
    form.strategy = 'script';
    expect(Object.keys(formErrors(form, section))).toEqual(['steps']);
  });

  it('needs whole numbers', () => {
    const form = toForm(section);
    form.timeoutMinutes = '2.5';
    form.healthStatus = '';
    expect(Object.keys(formErrors(form, section)).sort()).toEqual(['healthStatus', 'timeoutMinutes']);
  });

  it('refuses a command line with a control character', () => {
    const form = toForm(section);
    form.build = 'composer install\u0007';
    expect(Object.keys(formErrors(form, section))).toEqual(['build']);
  });
});

// Deploy Phase 2 plan PR 18 (DEPLOY-29, Q7): where a release comes from. A recipe that says nothing fetches on the
// Server; upload is the recipe's explicit choice, and needs the releases strategy.
describe('the source', () => {
  it('reads a recipe without a source as a fetch, and writes none for it', () => {
    const form = toForm(section);
    expect(form.source).toBe('fetch');
    expect('source' in fromForm(form, section).recipe).toBe(false);
  });

  it('writes upload, and keeps a fetch the file names', () => {
    const form = toForm(section);
    form.source = 'upload';
    const saved = fromForm(form, section);
    expect(saved.recipe.source).toBe('upload');
    expect(toForm(saved).source).toBe('upload');
    const explicit = { ...section, recipe: { ...section.recipe, source: 'fetch' as const } };
    expect(fromForm(toForm(explicit), explicit).recipe.source).toBe('fetch');
  });

  it('refuses upload with the script strategy', () => {
    const form = toForm(section);
    form.source = 'upload';
    form.strategy = 'script';
    form.steps = 'git pull --ff-only';
    expect(formErrors(form, section)).toEqual({ source: 'deploy.recipe.invalid.source' });
  });
});

// WP 15.15c (deploy Phase 2 plan §3.4, §3.7, PR 16): each environment's Servers, site, workers, scheduler and cron, as
// lines the form shows and the contract validates, as the Server page's renderer does (§4.2).
describe('Phase 2 environment settings', () => {
  const phase2: DeployProjectSection = {
    ...section,
    environments: {
      staging: {
        path: '/var/www/staging',
        servers: [{ host: 'web-1.example.com', migrate: true }, { host: 'web-2.example.com' }],
        site: {
          domains: ['shop.example.com', 'www.shop.example.com'],
          php: '8.3',
          tls: 'letsencrypt',
          clientMaxBodySize: '64m',
        },
        workers: [{ name: 'queue', command: 'php artisan queue:work --tries=3', processes: 2 }],
        schedule: true,
        cron: [{ name: 'report', schedule: '0 3 * * 1-5', command: 'php artisan report:daily' }],
      },
    },
  };

  it('shows each list one entry per line, and round-trips the section', () => {
    const form = toForm(phase2);
    const staging = form.environments['staging']!;
    expect(staging.servers).toBe('web-1.example.com migrate\nweb-2.example.com');
    expect(staging.domains).toBe('shop.example.com\nwww.shop.example.com');
    expect(staging.workers).toBe('queue 2 php artisan queue:work --tries=3');
    expect(staging.cron).toBe('report 0 3 * * 1-5 php artisan report:daily');
    expect([staging.siteOn, staging.tls, staging.schedule]).toEqual([true, true, true]);
    expect(fromForm(form, phase2)).toEqual(phase2);
    expect(formErrors(form, phase2)).toEqual({});
  });

  it('leaves out a site switched off, the scheduler off and empty lists', () => {
    const form = toForm(phase2);
    Object.assign(form.environments['staging']!, {
      siteOn: false,
      schedule: false,
      servers: '',
      workers: ' ',
      cron: '',
    });
    expect(fromForm(form, phase2).environments['staging']).toEqual({ path: '/var/www/staging' });
  });

  it('refuses a worker command Supervisor would cut at a comment, and a cron command with % (review focus 1)', () => {
    const form = toForm(phase2);
    form.environments['staging']!.workers = 'queue 2 php artisan queue:work --queue=high #fast';
    form.environments['staging']!.cron = 'report 0 3 * * * php artisan report --at=50%';
    expect(formErrors(form, phase2)).toEqual({
      'workers.staging': 'deploy.recipe.invalid.workers',
      'cron.staging': 'deploy.recipe.invalid.cron',
    });
  });

  it('refuses a malformed line, a domain nginx would refuse and two migrate Servers', () => {
    const form = toForm(phase2);
    Object.assign(form.environments['staging']!, {
      servers: 'web-1.example.com migrate\nweb-2.example.com migrate',
      domains: 'Shop.Example.com',
      workers: 'queue two php artisan queue:work',
      bodySize: '64 MB',
    });
    expect(Object.keys(formErrors(form, phase2)).sort()).toEqual([
      'servers.staging',
      'site.staging.bodySize',
      'site.staging.domains',
      'workers.staging',
    ]);
  });
});

// WP 15.22 (deploy Phase 4 plan §3.1.1): the recipe's smoke checks as a list of checks in the form, each with the
// schema's fields, validated by the same schema before save.
describe('smoke checks', () => {
  const smoke: DeployProjectSection = {
    ...section,
    recipe: {
      ...section.recipe,
      smoke: {
        checks: [
          {
            id: 'users',
            name: 'Users answer',
            kind: 'sql',
            sql: 'select count(*) from users',
            expect: { op: 'gt', value: 0 },
          },
          {
            id: 'paid',
            name: 'No unpaid',
            kind: 'sql',
            sql: 'select 1 from orders where paid = 0',
            expect: 'noRows',
          },
          {
            id: 'mode',
            name: 'Mode',
            kind: 'sql',
            sql: 'select mode from settings',
            expect: { op: 'eq', value: 'live' },
          },
          {
            id: 'queue',
            name: 'Queue set',
            kind: 'code',
            code: "return config('queue.default');",
            expect: 'truthy',
          },
        ],
      },
    },
  };

  it('shows each check’s fields, and round-trips the section', () => {
    const form = toForm(smoke);
    expect(form.smoke[0]).toEqual({
      id: 'users',
      name: 'Users answer',
      kind: 'sql',
      text: 'select count(*) from users',
      expect: 'compare',
      op: 'gt',
      value: '0',
    });
    expect(form.smoke[3]).toMatchObject({
      kind: 'code',
      text: "return config('queue.default');",
      expect: 'truthy',
    });
    expect(fromForm(form, smoke)).toEqual(smoke);
    expect(formErrors(form, smoke)).toEqual({});
  });

  it('adds a check, and leaves out the smoke key with none', () => {
    const form = toForm(section);
    expect(form.smoke).toEqual([]);
    expect('smoke' in fromForm(form, section).recipe).toBe(false);
    form.smoke.push({ ...blankSmokeCheck(), id: 'up', name: 'Up', text: 'select 1' });
    expect(fromForm(form, section).recipe.smoke).toEqual({
      checks: [{ id: 'up', name: 'Up', kind: 'sql', sql: 'select 1', expect: 'rows' }],
    });
    const removed = toForm(smoke);
    removed.smoke = [];
    expect('smoke' in fromForm(removed, smoke).recipe).toBe(false);
  });

  it('reads a compared value as a number, true or false, else as text', () => {
    const form = toForm(section);
    const check = (value: string) => {
      form.smoke = [{ ...blankSmokeCheck(), id: 'v', name: 'V', text: 'select 1', expect: 'compare', value }];
      return fromForm(form, section).recipe.smoke?.checks[0];
    };
    expect(check('-2.5')).toMatchObject({ expect: { op: 'eq', value: -2.5 } });
    expect(check('true')).toMatchObject({ expect: { op: 'eq', value: true } });
    expect(check('live')).toMatchObject({ expect: { op: 'eq', value: 'live' } });
  });

  it('names each smoke field the contract refuses, and repeated ids', () => {
    const form = toForm(smoke);
    Object.assign(form.smoke[0]!, { id: 'Bad Id', name: '', text: ' ', op: 'gt', value: 'many' });
    expect(formErrors(form, smoke)).toEqual({
      'smoke.0.id': 'deploy.recipe.invalid.smokeId',
      'smoke.0.name': 'deploy.recipe.invalid.smokeName',
      'smoke.0.text': 'deploy.recipe.invalid.smokeText',
      'smoke.0.value': 'deploy.recipe.invalid.smokeValue',
    });
    const repeated = toForm(smoke);
    repeated.smoke[2]!.id = 'paid';
    expect(formErrors(repeated, smoke)).toEqual({ smoke: 'deploy.recipe.invalid.smoke' });
  });
});

// WP 15.5 (deploy applet design §3.2): each environment's overrides of the recipe. An empty field uses the recipe's;
// the health check can also be turned off for one environment.
describe('environment overrides', () => {
  const overridden: DeployProjectSection = {
    ...section,
    environments: {
      staging: {
        path: '/var/www/staging',
        overrides: {
          build: ['composer install'],
          afterSwitch: ['php artisan horizon:terminate'],
          healthCheck: { url: 'https://staging.example.com/up', expectStatus: 204, timeoutSeconds: 10 },
        },
      },
      production: { path: '/var/www/shop', overrides: { healthCheck: null } },
    },
  };

  it('shows each override, empty for the recipe’s, and round-trips the section', () => {
    const form = toForm(overridden);
    expect(form.environments['staging']!.overrides).toEqual({
      build: 'composer install',
      beforeSwitch: '',
      afterSwitch: 'php artisan horizon:terminate',
      health: 'on',
      healthUrl: 'https://staging.example.com/up',
      healthStatus: '204',
      healthTimeout: '10',
    });
    expect(form.environments['production']!.overrides.health).toBe('off');
    expect(fromForm(form, overridden)).toEqual(overridden);
    expect(formErrors(form, overridden)).toEqual({});
  });

  it('leaves out overrides left empty, and the key with none', () => {
    const form = toForm(overridden);
    Object.assign(form.environments['staging']!.overrides, { build: ' ', afterSwitch: '', health: 'recipe' });
    form.environments['production']!.overrides.health = 'recipe';
    const saved = fromForm(form, overridden);
    expect(saved.environments['staging']).toEqual({ path: '/var/www/staging' });
    expect(saved.environments['production']).toEqual({ path: '/var/www/shop' });
  });

  it('adds an override to an environment without any', () => {
    const form = toForm(section);
    form.environments['staging']!.overrides.beforeSwitch = 'php artisan down';
    expect(fromForm(form, section).environments['staging']!.overrides).toEqual({
      afterSwitch: ['echo hi'],
      beforeSwitch: ['php artisan down'],
    });
  });

  it('names each override the contract refuses', () => {
    const form = toForm(overridden);
    Object.assign(form.environments['staging']!.overrides, {
      build: 'composer install\u0007',
      healthUrl: 'ftp://staging',
      healthTimeout: '0',
    });
    expect(formErrors(form, overridden)).toEqual({
      'overrides.staging.build': 'deploy.recipe.invalid.build',
      'overrides.staging.healthUrl': 'deploy.recipe.invalid.healthUrl',
      'overrides.staging.healthTimeout': 'deploy.recipe.invalid.healthTimeout',
    });
  });
});
