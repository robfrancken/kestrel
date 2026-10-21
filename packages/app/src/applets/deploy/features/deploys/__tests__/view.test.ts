import type {
  DeployMigrations,
  DeployMigrationsStatus,
  DeployPlanStep,
  DeployProjectSection,
  DeployWarning,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { brand } from '@suite/brand';

import {
  age,
  canCancelQuietly,
  formatDuration,
  isFinal,
  orderedStatements,
  planThen,
  planWarnings,
  projectFilePath,
  recipeCommands,
  runTone,
  shortSha,
  stepName,
} from '../composables/view';

// WP 15.5 (deploy applet design §4.1): what the run tab, the plan panel and the recipe approval show, as plain
// functions of the contract's values.

const recipe: DeployProjectSection['recipe'] = {
  strategy: 'releases',
  keepReleases: 5,
  shared: ['.env'],
  build: ['composer install', 'npm ci'],
  migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
  beforeSwitch: ['php artisan optimize'],
  afterSwitch: ['php artisan queue:restart'],
  healthCheck: null,
  timeoutMinutes: 30,
  steps: ['./deploy.sh'],
};

describe('runs', () => {
  it('gives each state a tone, never colour alone (the label comes from the locale)', () => {
    expect(runTone('succeeded')).toBe('success');
    expect(runTone('failed')).toBe('danger');
    expect(runTone('running')).toBe('warning');
    expect(runTone('awaitingApproval')).toBe('warning');
    expect(runTone('discarded')).toBe('neutral');
    expect(runTone('detached')).toBe('warning');
  });

  it('knows the final states', () => {
    expect(isFinal('cancelled')).toBe(true);
    expect(isFinal('preparing')).toBe(false);
  });

  it('shortens a SHA to 7 characters', () => {
    expect(shortSha('a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0')).toBe('a1b2c3d');
    expect(shortSha(null)).toBe('');
  });

  it('writes durations as minutes and padded seconds', () => {
    expect(formatDuration(72_400)).toEqual({ m: 1, s: '12' });
    expect(formatDuration(8_000)).toEqual({ m: 0, s: '08' });
    expect(formatDuration(null)).toBeNull();
  });
});

describe('steps', () => {
  it('names a built-in step by id and a recipe line by its list and number', () => {
    expect(stepName('switch')).toEqual({ key: 'switch' });
    expect(stepName('build:2')).toEqual({ key: 'build', n: 2 });
    expect(stepName('afterSwitch:1')).toEqual({ key: 'afterSwitch', n: 1 });
  });

  it('sums up what runs after approval: lists as counts, built-ins by name', () => {
    const steps: DeployPlanStep[] = [
      { id: 'build:1', stage: 'prepare', command: 'composer install' },
      { id: 'migrate', stage: 'activate', command: 'php artisan migrate --force' },
      { id: 'beforeSwitch:1', stage: 'activate', command: 'a' },
      { id: 'beforeSwitch:2', stage: 'activate', command: 'b' },
      { id: 'switch', stage: 'activate', command: null },
      { id: 'afterSwitch:1', stage: 'activate', command: 'c' },
      { id: 'health', stage: 'activate', command: null },
      { id: 'unlock', stage: 'activate', command: null },
    ];
    expect(planThen(steps)).toEqual([
      { key: 'migrate' },
      { key: 'beforeSwitch', n: 2 },
      { key: 'switch' },
      { key: 'afterSwitch', n: 1 },
      { key: 'health' },
      { key: 'unlock' },
    ]);
  });

  it('asks before cancelling only while migrate runs', () => {
    const run = (id: string, state: 'running' | 'ok') => ({ id, state });
    expect(canCancelQuietly([run('build:1', 'running')])).toBe(true);
    expect(canCancelQuietly([run('build:1', 'ok'), run('migrate', 'running')])).toBe(false);
  });
});

describe('migrations', () => {
  it('lists every statement with its migration, flagged ones first, keeping their order otherwise', () => {
    const migrations: DeployMigrations = {
      status: 'pending',
      driver: 'mysql',
      tableMissing: false,
      error: null,
      pending: [
        {
          name: 'add_coupons',
          statements: [{ sql: 'create table coupons (id int)', bindings: [], flags: [] }],
        },
        {
          name: 'drop_legacy',
          statements: [
            { sql: 'alter table orders drop column legacy', bindings: [], flags: ['alterDrop'] },
            { sql: 'update orders set x = 1', bindings: [], flags: ['missingWhere'] },
          ],
        },
      ],
    };
    expect(orderedStatements(migrations).map((s) => [s.migration, s.sql])).toEqual([
      ['drop_legacy', 'alter table orders drop column legacy'],
      ['drop_legacy', 'update orders set x = 1'],
      ['add_coupons', 'create table coupons (id int)'],
    ]);
  });

  it('warns of no preview only when the preview failed, as the core raises the rung only then', () => {
    const warnings: DeployWarning[] = ['noHealthCheck', 'noMigrationPreview'];
    const shown = (status: DeployMigrationsStatus) =>
      planWarnings({
        warnings,
        migrations: { status, driver: null, pending: [], tableMissing: false, error: null },
      });
    expect(shown('failed')).toEqual(['noHealthCheck', 'noMigrationPreview']);
    expect(shown('notPreviewed')).toEqual(['noHealthCheck']);
    expect(shown('pending')).toEqual(['noHealthCheck']);
  });
});

describe('the recipe approval', () => {
  const section: DeployProjectSection = {
    recipe,
    environments: {
      staging: { path: '/var/www/staging', overrides: { build: ['composer install --dev'] } },
      production: { path: '/var/www/shop' },
    },
  };

  it('lists the command lines an environment runs, in run order, its overrides applied', () => {
    expect(recipeCommands(section, 'production')).toEqual([
      'composer install',
      'npm ci',
      'php artisan migrate --force',
      'php artisan optimize',
      'php artisan queue:restart',
    ]);
    expect(recipeCommands(section, 'staging')[0]).toBe('composer install --dev');
  });

  it('lists only the steps for the script strategy, and nothing without the environment', () => {
    const script = { ...section, recipe: { ...recipe, strategy: 'script' as const } };
    expect(recipeCommands(script, 'production')).toEqual(['./deploy.sh']);
    expect(recipeCommands(section, 'local')).toEqual([]);
  });
});

describe('times and files', () => {
  const now = Date.parse('2026-10-21T12:00:00Z');

  it('says how long ago in the largest whole unit', () => {
    expect(age('2026-10-21T11:58:30Z', now)).toEqual({ unit: 'minutes', n: 1 });
    expect(age('2026-10-21T09:30:00Z', now)).toEqual({ unit: 'hours', n: 2 });
    expect(age('2026-10-18T12:00:00Z', now)).toEqual({ unit: 'days', n: 3 });
    expect(age(null, now)).toBeNull();
  });

  it('finds the project file in the Project folder, in its own separator', () => {
    const name = `.${brand.executableName}`;
    expect(projectFilePath('/Users/dev/Code/shop/')).toBe(`/Users/dev/Code/shop/${name}/project.json`);
    expect(projectFilePath('C:\\Code\\shop')).toBe(`C:\\Code\\shop\\${name}\\project.json`);
  });
});
