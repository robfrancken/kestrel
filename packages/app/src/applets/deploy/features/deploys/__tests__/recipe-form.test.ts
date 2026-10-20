import type { DeployProjectSection } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { formErrors, fromForm, toForm } from '../composables/recipe-form';

// WP 15.5 (deploy applet design §3.2, §4.1 "Recipe"): the Recipe tab's form and the project file's `deploy` key. Saving
// keeps what the form doesn't edit (unknown keys, each environment's overrides), and validation is the contract's own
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
  it('round-trips a section, keeping keys and overrides it does not edit', () => {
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
    form.environments['production'] = { path: '/var/www/shop', branch: '' };
    expect(fromForm(form, section).environments['production']).toEqual({ path: '/var/www/shop' });
  });

  it('removes an environment whose path is cleared, when it was not in the file', () => {
    const form = toForm(section);
    form.environments['production'] = { path: '', branch: '' };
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
    form.environments['staging'] = { path: 'relative/path', branch: '..bad' };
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
