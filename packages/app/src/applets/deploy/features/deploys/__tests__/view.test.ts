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
  barrierWaitingFor,
  canCancelQuietly,
  formatDuration,
  isFinal,
  legTone,
  orderedStatements,
  planThen,
  planWarnings,
  projectFilePath,
  recipeCommands,
  runTone,
  shortSha,
  initialsOf,
  targetState,
  targetServerNames,
  targetWhere,
  stepName,
} from '../composables/view';
import { envSummary, isEnvName, onServer, preferredHostKey } from '../composables/env';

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

// WP 15.15c (deploy Phase 2 plan §3.7): several Servers' legs.
describe('several Servers', () => {
  const leg = (serverName: string, state: Parameters<typeof legTone>[0]) => ({ serverName, state });

  it('tones each leg’s state', () => {
    expect(legTone('succeeded')).toBe('success');
    expect(legTone('reverted')).toBe('danger');
    expect(legTone('waiting')).toBe('warning');
    expect(legTone('pending')).toBe('neutral');
  });

  it('names the Servers the barrier waits for, only while some wait', () => {
    expect(
      barrierWaitingFor([leg('web-1', 'preswitch'), leg('web-2', 'waiting'), leg('web-3', 'preswitch')]),
    ).toEqual(['web-1', 'web-3']);
    expect(barrierWaitingFor([leg('web-1', 'preswitch'), leg('web-2', 'preswitch')])).toEqual([]);
    expect(barrierWaitingFor([leg('web-1', 'switching'), leg('web-2', 'switching')])).toEqual([]);
    expect(barrierWaitingFor([])).toEqual([]);
  });
});

// WP 15.15c (deploy Phase 2 plan §3.6): the Environment tab's rules.
describe('the environment’s .env and deploy key', () => {
  const t = (key: string, params: Record<string, unknown>) =>
    `${key.split('.').at(-1)}:${String(params['names'])}`;

  it('names the Server only for an environment with several', () => {
    const one = { servers: [{ id: 's1', name: 'web', host: 'web', migrate: true }] };
    const two = { servers: [...one.servers, { id: 's2', name: 'web-2', host: 'web-2', migrate: false }] };
    expect(onServer(one, 's1')).toEqual({});
    expect(onServer(two, 's2')).toEqual({ serverId: 's2' });
    expect(onServer(two, null)).toEqual({});
  });

  it('says what Save sends by key name only', () => {
    expect(
      envSummary(
        [
          { name: 'A', secret: 'one' },
          { name: 'B', secret: 'two' },
          { name: 'C', secret: null },
        ],
        t,
      ),
    ).toBe('summarySet:A, B; summaryRemove:C');
    expect(envSummary([], t)).toBe('');
  });

  it('checks a key name as phpdotenv reads it', () => {
    expect(isEnvName('APP_KEY')).toBe(true);
    expect(isEnvName('_x1')).toBe(true);
    expect(isEnvName('1BAD')).toBe(false);
    expect(isEnvName('BAD-NAME')).toBe(false);
  });

  it('trusts the strongest key the git host offered', () => {
    const rsa = { type: 'rsa', fingerprint: 'SHA256:r' } as const;
    const ecdsa = { type: 'ecdsa', fingerprint: 'SHA256:e' } as const;
    const ed25519 = { type: 'ed25519', fingerprint: 'SHA256:d' } as const;
    expect(preferredHostKey([rsa, ed25519, ecdsa])).toEqual(ed25519);
    expect(preferredHostKey([rsa, ecdsa])).toEqual(ecdsa);
    expect(preferredHostKey([])).toBeNull();
  });
});

describe('where a target deploys to', () => {
  const t = (key: string, params?: Record<string, unknown>): string =>
    `${key}${JSON.stringify(params ?? {})}`;
  const linked = (...names: string[]) =>
    names.map((name, index) => ({ id: name, name, host: `${name}.example.com`, migrate: index === 0 }));
  it('names the server and path, the server alone, or that none is linked', () => {
    const server = { id: 's', name: 'shop-prod' };
    expect(targetWhere({ server, servers: [], settings: { path: '/var/www/shop' } }, t)).toBe(
      'deploy.sidebar.where{"server":"shop-prod","path":"/var/www/shop"}',
    );
    expect(targetWhere({ server, servers: [], settings: null }, t)).toBe('shop-prod');
    expect(targetWhere({ server: null, servers: [], settings: null }, t)).toBe('deploy.sidebar.noServer{}');
  });

  // UI hunt 2026-11-15: Fleet, linked to web-1 and web-2, said only web-1.
  it('names every linked Server, the migrate one first, and counts them past three', () => {
    const server = { id: 'web-1', name: 'web-1' };
    expect(targetServerNames({ server, servers: linked('web-1', 'web-2') })).toEqual(['web-1', 'web-2']);
    expect(targetServerNames({ server, servers: [] })).toEqual(['web-1']);
    expect(targetServerNames({ server: null, servers: [] })).toEqual([]);
    expect(
      targetWhere({ server, servers: linked('web-1', 'web-2'), settings: { path: '/var/www/fleet' } }, t),
    ).toBe('deploy.sidebar.where{"server":"web-1, web-2","path":"/var/www/fleet"}');
    expect(targetWhere({ server, servers: linked('a', 'b', 'c', 'd'), settings: null }, t)).toBe(
      'deploy.toolbar.servers{"count":4}',
    );
  });
});

// UI design pass (board OrbEnv): the list of environments says each one's state in words, in its tone.
describe('an environment’s state in the list', () => {
  const t = (key: string, params?: Record<string, unknown>): string =>
    `${key}${JSON.stringify(params ?? {})}`;
  const now = Date.parse('2026-11-13T12:00:00Z');
  const server = { id: 's', name: 'shop-prod' };
  const run = (state: string, finishedAt: string | null = '2026-11-13T10:00:00Z') =>
    ({ state, finishedAt }) as never;

  it('says no server is linked before anything else', () => {
    expect(targetState({ server, problem: 'noServer', lastRun: run('failed') }, t, now)).toEqual({
      text: 'deploy.sidebar.state.noServer{}',
      tone: 'neutral',
    });
    expect(targetState({ server: null, problem: 'noRecipe', lastRun: null }, t, now).text).toBe(
      'deploy.sidebar.state.noServer{}',
    );
  });

  it('says another problem needs setting up', () => {
    expect(targetState({ server, problem: 'noRecipe', lastRun: null }, t, now).text).toBe(
      'deploy.sidebar.state.setUp{}',
    );
    expect(targetState({ server, problem: 'recipeNotApproved', lastRun: null }, t, now).text).toBe(
      'deploy.sidebar.state.setUp{}',
    );
  });

  it('says the last deploy failed, in red', () => {
    expect(targetState({ server, problem: null, lastRun: run('failed') }, t, now)).toEqual({
      text: 'deploy.sidebar.state.failed{}',
      tone: 'danger',
    });
  });

  it('says how long ago the last deploy went out, in green', () => {
    expect(targetState({ server, problem: null, lastRun: run('succeeded') }, t, now)).toEqual({
      text: 'deploy.sidebar.state.deployed{"age":"deploy.age.hours{\\"n\\":2}"}',
      tone: 'success',
    });
  });

  it('names a run that hasn’t finished by its state, and an environment never deployed', () => {
    expect(targetState({ server, problem: null, lastRun: run('running', null) }, t, now)).toEqual({
      text: 'deploy.state.running{}',
      tone: 'warning',
    });
    expect(targetState({ server, problem: null, lastRun: null }, t, now).text).toBe(
      'deploy.sidebar.state.never{}',
    );
  });
});

// UI design pass v2 (board OrbEnv): a person's avatar shows their initials.
describe('initials', () => {
  it('takes the first letters of the first two words, or the first two of one word, upper-cased', () => {
    expect(initialsOf('Sam Rivera')).toBe('SR');
    expect(initialsOf('ana')).toBe('AN');
    expect(initialsOf('  kim   patel  lee ')).toBe('KP');
    expect(initialsOf('')).toBe('?');
  });
});
