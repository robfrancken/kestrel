import { suiteError, type SiteBranch } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { BranchJob, JobDatabase } from '#core/applets/sites/branches/job';
import { jobSteps, type StepDeps } from '#core/applets/sites/branches/steps';

// Local sites design §9.2 and the review of #164: a branch site records its database only once {brand} created it,
// so a run that fails before (or at) the database step leaves nothing for remove or reset to drop.

const MYSQL: JobDatabase = {
  engine: 'mysql',
  label: 'mysql',
  name: 'shop_feature_x',
  connectionId: 'db-1',
  file: null,
  copyFrom: null,
  mode: 'seed',
};

function job(recreate: boolean): BranchJob {
  return {
    kind: recreate ? 'resetDatabase' : 'create',
    projectId: 'p1',
    context: { projectId: 'p1', environmentKey: 'local' },
    riskClass: recreate ? 'destructive' : 'execute',
    repository: '/code/shop',
    worktree: '/code/shop.worktrees/feature-x',
    siteRoot: '/code/shop.worktrees/feature-x',
    database: MYSQL,
    recipeLines: [],
    processLines: [],
    pm: 'npm',
    steps: [{ id: 'database', do: 'database', recreate }],
    siteId: 'site-1',
    create: null,
  };
}

const unused = () => Promise.reject(new Error('not used here'));

function setup(sql: { create?: () => Promise<void>; drop?: () => Promise<void> }) {
  const saved: (SiteBranch['database'] | 'unset')[] = [];
  const calls: string[] = [];
  const deps: StepDeps = {
    git: {
      binary: 'git',
      queries: {
        topLevel: unused,
        commit: unused,
        subject: unused,
        originUrl: unused,
        worktrees: unused,
        dirty: unused,
        branches: unused,
      },
    },
    egress: { allow: () => ({ revoke: () => undefined }), noteUse: () => undefined },
    database: {
      create: () => {
        calls.push('create');
        return sql.create?.() ?? Promise.resolve();
      },
      drop: () => {
        calls.push('drop');
        return sql.drop?.() ?? Promise.resolve();
      },
    },
    sites: {
      launch: unused,
      stop: unused,
      forget: unused,
      context: unused,
      logs: { open: unused, note: unused },
    },
    record: () => null,
    setHead: () => undefined,
    setDatabase: (_siteId, database) => {
      saved.push(database);
    },
    exclusive: (_repository, run) => run(),
    readText: unused,
    exists: unused,
    now: () => '2026-10-21T10:00:00.000Z',
    platform: 'darwin',
  };
  return { deps, saved, calls };
}

const recorded = {
  engine: 'mysql',
  name: 'shop_feature_x',
  connectionId: 'db-1',
  file: null,
  createdBy: 'sites',
};

describe('the database step', () => {
  it('records the database once CREATE succeeded', async () => {
    const { deps, saved } = setup({});
    await jobSteps(job(false), 'site-1', deps)[0]!.run(new AbortController().signal);
    expect(saved).toEqual([recorded]);
  });

  it('records nothing when CREATE fails: the name may be someone else’s database', async () => {
    const { deps, saved } = setup({
      create: () => Promise.reject(suiteError('QUERY_ERROR', 'database exists')),
    });
    await expect(
      jobSteps(job(false), 'site-1', deps)[0]!.run(new AbortController().signal),
    ).rejects.toThrow();
    expect(saved).toEqual([]);
  });

  it('on reset, forgets the database once dropped, and records it again once created', async () => {
    const { deps, saved, calls } = setup({ create: () => Promise.reject(suiteError('QUERY_ERROR', 'no')) });
    await expect(jobSteps(job(true), 'site-1', deps)[0]!.run(new AbortController().signal)).rejects.toThrow();
    expect(calls).toEqual(['drop', 'create']);
    expect(saved).toEqual([null]);

    const ok = setup({});
    await jobSteps(job(true), 'site-1', ok.deps)[0]!.run(new AbortController().signal);
    expect(ok.saved).toEqual([null, recorded]);
  });
});
