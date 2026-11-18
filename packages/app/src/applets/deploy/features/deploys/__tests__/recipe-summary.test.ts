import {
  DeployMigratePreviewSchema,
  DeployProjectSectionSchema,
  type DeployProjectSection,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { recipeMore, recipeSummary } from '../composables/recipe-summary';
import catalog from '../locales/en.json';

// The Recipe tab's read-only summary (UI design pass v2, board OrbRecipe): the saved section as groups of rows with
// their values and badges, and what folds under More.

const t = (key: string, params?: Record<string, unknown>): string =>
  params ? `${key} ${JSON.stringify(params)}` : key;

const section = (
  recipe: Record<string, unknown>,
  environments: Record<string, unknown> = {},
): DeployProjectSection => DeployProjectSectionSchema.parse({ recipe, environments });

const ctx = {
  environment: { key: 'staging', name: 'Staging' },
  gitRemote: 'git@github.com:acme/shop.git',
  defaultBranch: 'main',
};

const rowsOf = (groups: ReturnType<typeof recipeSummary>, id: string) =>
  groups.find((group) => group.id === id)?.rows ?? [];

describe('recipeSummary', () => {
  it('reads a zero-downtime recipe: the code, one row per build step, and the going-live settings with their badges', () => {
    const groups = recipeSummary(
      t,
      section(
        {
          php: '8.4',
          build: ['composer install --no-dev', 'npm ci && npm run build'],
          migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
          healthCheck: { url: 'http://127.0.0.1/up' },
          keepReleases: 5,
        },
        { staging: { path: '/var/www/shop', branch: 'develop' } },
      ),
      ctx,
    );

    expect(groups.map((group) => group.id)).toEqual(['code', 'build', 'live']);
    expect(rowsOf(groups, 'code').map((row) => [row.id, row.values.map((value) => value.text)])).toEqual([
      ['strategy', ['deploy.recipe.strategyName.releases']],
      ['repository', ['git@github.com:acme/shop.git']],
      ['branch', ['develop']],
      ['path', ['/var/www/shop']],
      ['php', ['8.4']],
    ]);
    const build = rowsOf(groups, 'build');
    expect(build.map((row) => row.values[0]?.text)).toEqual([
      'composer install --no-dev',
      'npm ci && npm run build',
      'deploy.recipe.summary.minutes {"n":30}',
    ]);
    expect(build[0]?.values[0]?.mono).toBe(true);
    const live = rowsOf(groups, 'live');
    expect(live.find((row) => row.id === 'migrate')?.badge).toBe('flagged');
    expect(live.find((row) => row.id === 'health')?.badge).toBe('rollsBack');
    expect(live.find((row) => row.id === 'keepReleases')?.values[0]?.text).toContain('"n":5');
  });

  // 2.66.0: every preview's SQL shows in the plan, Doctrine's and Prisma's as Laravel's.
  it('marks migrations previewed for every preview kind, and not without one', () => {
    const badge = (preview: 'laravel' | 'doctrine' | 'prisma' | 'rails' | 'none') =>
      rowsOf(recipeSummary(t, section({ migrate: { run: 'migrate', preview } }), ctx), 'live').find(
        (row) => row.id === 'migrate',
      )?.badge;
    for (const preview of ['laravel', 'doctrine', 'prisma', 'rails'] as const)
      expect(badge(preview), preview).toBe('flagged');
    expect(badge('none')).toBeUndefined();
  });

  // 2.81.0: the Recipe editor lists the contract's preview kinds, so each one needs its name and its hint.
  it('names and explains every preview kind the contract lists, Rails’ too', () => {
    const { previewName, previewHint } = catalog.deploy.recipe;
    for (const preview of DeployMigratePreviewSchema.options) {
      expect(previewName, preview).toHaveProperty(preview);
      expect(previewHint, preview).toHaveProperty(preview);
    }
    expect(previewName).toHaveProperty('rails', 'Rails');
  });

  it('says Off for no migrations and no health check, with no badge, and the default branch for an environment without one', () => {
    const groups = recipeSummary(t, section({ migrate: null }, { staging: { path: '/var/www/shop' } }), ctx);
    const live = rowsOf(groups, 'live');
    for (const id of ['migrate', 'health']) {
      const row = live.find((each) => each.id === id);
      expect(row?.values[0]?.text).toBe('deploy.recipe.summary.off');
      expect(row?.badge).toBeUndefined();
    }
    expect(rowsOf(groups, 'build')[0]?.id).toBe('noSteps');
    expect(rowsOf(groups, 'code').find((row) => row.id === 'branch')?.values[0]?.text).toBe('main');
  });

  it('reads a script recipe by its steps, with no repository, migrations or releases', () => {
    const groups = recipeSummary(t, section({ strategy: 'script', steps: ['./deploy.sh'] }), {
      ...ctx,
      environment: null,
    });
    expect(groups.map((group) => group.id)).toEqual(['code', 'build']);
    expect(rowsOf(groups, 'code').map((row) => row.id)).toEqual(['strategy']);
    expect(rowsOf(groups, 'build')[0]?.values[0]?.text).toBe('./deploy.sh');
  });

  it('names an upload instead of the repository', () => {
    const groups = recipeSummary(t, section({ source: 'upload' }), ctx);
    expect(rowsOf(groups, 'code').map((row) => row.id)).toContain('source');
    expect(rowsOf(groups, 'code').map((row) => row.id)).not.toContain('repository');
  });
});

describe('recipeMore', () => {
  it('folds the shared paths, the commands around the switch and each environment’s overrides', () => {
    const more = recipeMore(
      t,
      section(
        { afterSwitch: ['php artisan queue:restart'] },
        {
          production: {
            path: '/var/www/shop',
            overrides: { build: ['npm run build:prod'], healthCheck: null },
          },
        },
      ),
      [
        { key: 'staging', name: 'Staging' },
        { key: 'production', name: 'Production' },
      ],
    );
    expect(more.map((row) => row.id)).toEqual(['shared', 'afterSwitch', 'overrides.production']);
    expect(more[0]?.values.map((value) => value.text)).toEqual(['.env', 'storage']);
    expect(more[2]?.values.map((value) => value.text)).toEqual([
      'deploy.recipe.build',
      'deploy.recipe.health',
    ]);
  });
});
