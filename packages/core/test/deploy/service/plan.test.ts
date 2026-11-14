import { describe, expect, it } from 'vitest';

import {
  approvalSummary,
  finishPlan,
  planMigrations,
  recipeChanged,
  serverReaches,
  type PlanInput,
} from '#core/applets/deploy/plan';
import type { ResolvedDeployRecipe } from '#core/applets/deploy/recipe';

// The plan (deploy applet design §3.5–§3.6): the migrations it shows and their flags, its hash, and its summary.

const recipe: ResolvedDeployRecipe = {
  strategy: 'releases',
  repository: 'git@github.com:acme/shop.git',
  php: null,
  keepReleases: 5,
  shared: ['.env'],
  build: ['composer install', 'npm ci && npm run build'],
  migrate: { run: 'php artisan migrate --force', preview: 'laravel' },
  beforeSwitch: [],
  afterSwitch: ['php artisan queue:restart'],
  healthCheck: null,
  timeoutMinutes: 30,
  steps: [],
};

const commit = {
  sha: 'a'.repeat(40),
  subject: 'Fix checkout',
  author: 'Ana',
  at: '2026-10-20T10:00:00.000Z',
};

const preview = {
  driver: 'pgsql',
  tableMissing: false,
  error: null,
  pending: [
    {
      name: '2026_10_19_drop_legacy',
      statements: [
        { sql: 'alter table "orders" drop column "legacy"', bindings: [] },
        { sql: 'update "orders" set "total" = ?', bindings: [0] },
      ],
    },
  ],
};

const input = (patch: Partial<PlanInput> = {}): PlanInput => ({
  kind: 'deploy',
  ref: 'main',
  commit,
  commits: [commit],
  moreCommits: 0,
  previous: null,
  releaseId: '20261020-100000-aaaaaaa',
  migrations: planMigrations(recipe, 'deploy', preview),
  steps: [{ id: 'migrate', stage: 'activate', command: 'php artisan migrate --force' }],
  warnings: [],
  serverReaches: [],
  rung: { rung: 'typed', source: 'default', team: null },
  recipeChanged: null,
  servers: [],
  gates: [],
  upload: null,
  ...patch,
});

const binding = {
  serverId: 'srv1',
  path: '/var/www/shop',
  recipe,
  script: '#!/usr/bin/env bash\n',
  servers: [],
  uploads: [],
};
const NOW = Date.parse('2026-10-20T10:00:00.000Z');

describe('planMigrations', () => {
  it('flags destructive statements with the SQL classifier, for the reported driver', () => {
    const migrations = planMigrations(recipe, 'deploy', preview);
    expect(migrations.status).toBe('pending');
    expect(migrations.pending[0]?.statements.map((s) => s.flags)).toEqual([['alterDrop'], ['missingWhere']]);
  });

  // 2.66.0: Prisma's preview sends each migration's file whole; Doctrine's and Laravel's, one statement at a time.
  it('splits a whole migration file into its statements before flagging them, and leaves single statements as sent', () => {
    const prisma = { ...recipe, migrate: { run: 'npx prisma migrate deploy', preview: 'prisma' as const } };
    const file =
      '-- CreateTable\nCREATE TABLE "coupons" ("id" SERIAL NOT NULL);\n\n-- DropColumn\nALTER TABLE "posts" DROP COLUMN "title";\n';
    const migrations = planMigrations(prisma, 'deploy', {
      ...preview,
      pending: [{ name: '20261114093000_add_coupons', statements: [{ sql: file, bindings: [] }] }],
    });
    const statements = migrations.pending[0]?.statements ?? [];
    expect(statements.map((statement) => statement.flags)).toEqual([[], ['alterDrop']]);
    expect(statements[0]?.sql).toContain('CREATE TABLE "coupons"');
    expect(statements[1]?.sql).toContain('ALTER TABLE "posts" DROP COLUMN "title"');
    // A statement with bindings, or one alone, stays exactly as sent.
    const one = { sql: 'delete from "carts" where "id" = ?', bindings: [1] };
    const alone = planMigrations(recipe, 'deploy', {
      ...preview,
      pending: [{ name: 'm', statements: [one] }],
    });
    expect(alone.pending[0]?.statements).toEqual([{ ...one, flags: [] }]);
  });

  it('says what wasn’t previewed, and fails a preview that errored or is too large to show', () => {
    expect(planMigrations(recipe, 'rollback', preview).status).toBe('none');
    expect(planMigrations({ ...recipe, migrate: null }, 'deploy', null).status).toBe('none');
    expect(planMigrations({ ...recipe, strategy: 'script' }, 'deploy', null).status).toBe('notPreviewed');
    expect(planMigrations({ ...recipe, migrate: { run: 'x', preview: 'none' } }, 'deploy', null).status).toBe(
      'notPreviewed',
    );
    expect(planMigrations(recipe, 'deploy', { ...preview, pending: [] })).toMatchObject({
      status: 'none',
      driver: 'pgsql',
    });
    const failed = planMigrations(recipe, 'deploy', {
      ...preview,
      error: `postgres://app:hunter2@db/app ${'x'.repeat(9000)}`,
    });
    expect(failed).toMatchObject({ status: 'failed', pending: [] });
    expect(failed.error).not.toContain('hunter2');
    expect(Buffer.byteLength(failed.error ?? '')).toBeLessThanOrEqual(4096);
    const huge = {
      ...preview,
      pending: [{ name: 'big', statements: [{ sql: 'x'.repeat(1024 * 1024 + 1), bindings: [] }] }],
    };
    expect(planMigrations(recipe, 'deploy', huge)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('too large') as string,
    });
    expect(planMigrations(recipe, 'deploy', null).status).toBe('failed');
  });
});

describe('finishPlan', () => {
  it('hashes the target, commit, release, script, steps, statements, recipe and createdAt', () => {
    const base = finishPlan(input(), binding, NOW).hash;
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(finishPlan(input(), binding, NOW).hash).toBe(base);
    const changed = [
      finishPlan(input({ commit: { ...commit, sha: 'b'.repeat(40) } }), binding, NOW),
      finishPlan(input({ releaseId: '20261020-100001-aaaaaaa' }), binding, NOW),
      finishPlan(input(), { ...binding, script: '#!/usr/bin/env bash\nset -e\n' }, NOW),
      finishPlan(input(), { ...binding, path: '/var/www/other' }, NOW),
      finishPlan(input(), { ...binding, recipe: { ...recipe, keepReleases: 6 } }, NOW),
      finishPlan(input({ steps: [] }), binding, NOW),
      finishPlan(
        input({
          migrations: planMigrations(recipe, 'deploy', {
            ...preview,
            pending: [{ ...preview.pending[0]!, statements: [{ sql: 'select 1', bindings: [1] }] }],
          }),
        }),
        binding,
        NOW,
      ),
      finishPlan(input(), binding, NOW + 1),
      // The security review of #299: what an upload sent, not only its commit.
      finishPlan(
        input(),
        { ...binding, uploads: [{ serverId: 'srv1', bytes: 10, sha256: 'a'.repeat(64) }] },
        NOW,
      ),
      finishPlan(
        input(),
        { ...binding, uploads: [{ serverId: 'srv1', bytes: 10, sha256: 'b'.repeat(64) }] },
        NOW,
      ),
    ];
    expect(new Set([base, ...changed.map((plan) => plan.hash)]).size).toBe(changed.length + 1);
  });

  it('covers every Server’s release and the two stages it runs there (deploy Phase 2 plan §3.7)', () => {
    const leg = (serverId: string) => ({
      serverId,
      path: '/var/www/shop',
      releaseId: '20261020-100000-aaaaaaa',
      scripts: ['# preswitch\n', '# switch\n'],
    });
    const fleet = { ...binding, servers: [leg('srv1'), leg('srv2')] };
    const base = finishPlan(input(), fleet, NOW).hash;
    const changed = [
      binding,
      { ...fleet, servers: [leg('srv1')] },
      { ...fleet, servers: [leg('srv1'), leg('srv3')] },
      { ...fleet, servers: [leg('srv1'), { ...leg('srv2'), path: '/var/www/other' }] },
      { ...fleet, servers: [leg('srv1'), { ...leg('srv2'), releaseId: '20261020-100001-aaaaaaa' }] },
      {
        ...fleet,
        servers: [leg('srv1'), { ...leg('srv2'), scripts: ['# preswitch\nset -e\n', '# switch\n'] }],
      },
      {
        ...fleet,
        servers: [leg('srv1'), { ...leg('srv2'), scripts: ['# preswitch\n', '# switch\nset -e\n'] }],
      },
    ].map((each) => finishPlan(input(), each, NOW).hash);
    expect(new Set([base, ...changed]).size).toBe(changed.length + 1);
  });

  it('expires 15 minutes on, caps steps and hosts, and keeps each warning once', () => {
    const plan = finishPlan(
      input({
        steps: Array.from({ length: 500 }, (_, n) => ({
          id: `build:${(n % 900) + 1}`,
          stage: 'prepare' as const,
          command: 'x',
        })),
        serverReaches: Array.from({ length: 60 }, (_, n) => `h${n}.example.com`),
        warnings: ['noHealthCheck', false, 'noHealthCheck'],
      }),
      binding,
      NOW,
    );
    expect(plan).toMatchObject({
      createdAt: '2026-10-20T10:00:00.000Z',
      expiresAt: '2026-10-20T10:15:00.000Z',
    });
    expect(plan.steps).toHaveLength(420);
    expect(plan.serverReaches).toHaveLength(50);
    expect(plan.warnings).toEqual(['noHealthCheck']);
  });
});

describe('the plan’s facts', () => {
  it('summarises a plan in facts only', () => {
    const plan = finishPlan(input({ moreCommits: 2 }), binding, NOW);
    expect(approvalSummary(plan, 'web-1:/var/www/shop')).toBe(
      'deploy main@aaaaaaa · 3 commits · migrations 1 (alterDrop 1, missingWhere 1) · web-1:/var/www/shop',
    );
    const rollback = finishPlan(
      input({ kind: 'rollback', commit: null, migrations: planMigrations(recipe, 'rollback', null) }),
      binding,
      NOW,
    );
    expect(approvalSummary(rollback, 'web-1:/var/www/shop')).toBe(
      'rollback to 20261020-100000-aaaaaaa · web-1:/var/www/shop',
    );
  });

  it('names the hosts the server reaches, from the recipe', () => {
    expect(serverReaches(recipe)).toEqual(['github.com:22', 'repo.packagist.org', 'registry.npmjs.org']);
    expect(
      serverReaches({ ...recipe, repository: 'ssh://git@git.acme.dev:2222/shop.git', build: [] }),
    ).toEqual(['git.acme.dev:2222']);
    expect(serverReaches({ ...recipe, repository: '/srv/git/app.git', build: [] })).toEqual([]);
  });

  it('diffs the recipe against the last deploy', () => {
    expect(recipeChanged(null, 'a')).toBeNull();
    expect(recipeChanged('a\nb', 'a\nb')).toBeNull();
    expect(recipeChanged('a\nb', 'a\nc')?.diff).toBe(
      '--- last deploy\n+++ this deploy\n@@ -1,2 +1,2 @@\n a\n-b\n+c',
    );
    // In order (deploy Phase 2 plan §2 choice 9): a moved line shows where it went.
    expect(recipeChanged('a\nb\nc', 'b\nc\na')?.diff).toContain('@@ -1,3 +1,3 @@\n-a\n b\n c');
  });
});
