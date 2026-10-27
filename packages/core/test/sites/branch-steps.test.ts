import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError, type SiteBranch } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { BranchJob, JobDatabase } from '#core/applets/sites/branches/job';
import { regularFileInside } from '#core/applets/sites/branches/files';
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
    untrusted: false,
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
        entries: unused,
        show: unused,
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
    snapshots: { run: unused, seeded: unused },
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
    grantDatabase: () => Promise.resolve(),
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

describe('the SQLite database step (§6.3)', () => {
  const SQLITE: JobDatabase = {
    engine: 'sqlite',
    label: 'sqlite',
    name: 'database.sqlite',
    connectionId: null,
    file: null,
    copyFrom: null,
    mode: 'migrate',
  };

  it('grants the database path to the file it created in the worktree, and to nothing else', async () => {
    const worktree = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-branch-sqlite-')));
    try {
      const file = path.join(worktree, 'database', 'database.sqlite');
      const sqlite = { ...job(false), worktree, siteRoot: worktree, database: { ...SQLITE, file } };
      const { deps, saved, calls } = setup({});
      const granted: string[] = [];
      deps.grantDatabase = (granting) => {
        granted.push(granting);
        return Promise.resolve();
      };
      await jobSteps(sqlite, 'site-1', deps)[0]!.run(new AbortController().signal);
      expect(existsSync(file)).toBe(true);
      expect(granted).toEqual([file]);
      expect(calls).toEqual([]);
      expect(saved).toEqual([expect.objectContaining({ engine: 'sqlite', file })]);
    } finally {
      rmSync(worktree, { recursive: true, force: true });
    }
  });

  it('grants nothing when the file can’t be written inside the worktree', async () => {
    const worktree = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-branch-sqlite-')));
    try {
      const file = path.join(worktree, '..', 'elsewhere.sqlite');
      const sqlite = { ...job(false), worktree, siteRoot: worktree, database: { ...SQLITE, file } };
      const { deps } = setup({});
      const granted: string[] = [];
      deps.grantDatabase = (granting) => {
        granted.push(granting);
        return Promise.resolve();
      };
      await expect(jobSteps(sqlite, 'site-1', deps)[0]!.run(new AbortController().signal)).rejects.toThrow();
      expect(granted).toEqual([]);
    } finally {
      rmSync(worktree, { recursive: true, force: true });
    }
  });
});

describe('the file a grant names', () => {
  const posix = process.platform !== 'win32';

  function worktree(): string {
    return realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-branch-grant-')));
  }

  it('is a regular file inside the worktree', async () => {
    const root = worktree();
    try {
      const file = path.join(root, 'database', 'database.sqlite');
      mkdirSync(path.dirname(file));
      writeFileSync(file, '');
      await expect(regularFileInside(root, file)).resolves.toBeUndefined();
      // A folder there is no database file.
      mkdirSync(path.join(root, 'folder.sqlite'));
      await expect(regularFileInside(root, path.join(root, 'folder.sqlite'))).rejects.toMatchObject({
        code: 'IO_ERROR',
      });
      await expect(regularFileInside(root, path.join(root, 'missing.sqlite'))).rejects.toMatchObject({
        code: 'IO_ERROR',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(!posix)('is never a link, nor in a folder that became a link out of the worktree', async () => {
    const root = worktree();
    const elsewhere = worktree();
    try {
      writeFileSync(path.join(elsewhere, 'main.sqlite'), '');
      // Swapped for a link after the core made it (the race of #270's review).
      symlinkSync(path.join(elsewhere, 'main.sqlite'), path.join(root, 'database.sqlite'));
      await expect(regularFileInside(root, path.join(root, 'database.sqlite'))).rejects.toMatchObject({
        code: 'IO_ERROR',
      });
      symlinkSync(elsewhere, path.join(root, 'database'));
      await expect(regularFileInside(root, path.join(root, 'database', 'main.sqlite'))).rejects.toMatchObject(
        {
          code: 'IO_ERROR',
        },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
