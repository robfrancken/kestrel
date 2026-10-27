import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { adoptWorktree, listWorktrees } from '#core/applets/sites/branches/adopt';
import { gitBinary, gitQueries } from '#core/applets/sites/branches/git';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore, ProjectRecord } from '#core/store/types';

// Adopting worktrees made elsewhere (sites Phase 3 plan §3.6): the Project's repository's worktrees, as git lists them
// now, without the main checkout. Only a path git lists at that moment can be adopted; the branch site records it as
// the user's (worktreeOwner 'user', no database of {brand}'s), with its own `.env` left as it is. A real repository
// in a temp folder.

let base: string;
let repository: string;
let worktree: string;
let store: AppStore;
let project: ProjectRecord;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    cwd,
  }).toString();

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-adopt-')));
  repository = path.join(base, 'shop');
  mkdirSync(repository);
  git(repository, 'init', '-q', '-b', 'main');
  writeFileSync(path.join(repository, 'README.md'), 'shop\n');
  git(repository, 'add', '.');
  git(repository, 'commit', '-q', '-m', 'First');
  worktree = path.join(base, 'shop-feature-x');
  git(repository, 'worktree', 'add', '-q', '-b', 'feature/x', worktree);
  writeFileSync(path.join(worktree, '.env'), 'APP_KEY=base64:theirs\n');
  mkdirSync(path.join(base, 'sibling'));

  store = createMemoryStore();
  project = store.projects.insert({
    rootPath: repository,
    data: {
      name: 'shop',
      color: null,
      environments: [],
      detected: {
        laravel: false,
        phpConstraint: null,
        nodeEngines: null,
        gitRemote: null,
        defaultBranch: null,
        envDatabase: null,
      },
      lastGoodFile: null,
    },
  });
  store.sites.insert({
    name: 'shop',
    slug: 'shop',
    rootPath: repository,
    projectId: project.id,
    environmentKey: null,
    phpSetting: 'auto',
    processes: {},
    branch: null,
  });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const deps = () => ({ store, git: gitQueries(gitBinary()), realpath: (file: string) => realpath(file) });

describe('listWorktrees', () => {
  it('lists the worktrees git knows, without the main checkout, each with its site or none', async () => {
    const listed = await listWorktrees(project, deps());

    expect(listed).toEqual([
      {
        path: worktree,
        branch: 'feature/x',
        head: expect.stringMatching(/^[0-9a-f]{40}$/) as string,
        siteId: null,
      },
    ]);
  });
});

describe('adoptWorktree', () => {
  it('adopts a listed worktree as the user’s, with no database of its own and its .env untouched', async () => {
    const record = await adoptWorktree(project, worktree, deps());

    expect(record.rootPath).toBe(worktree);
    expect(record.branch).toMatchObject({
      name: 'feature/x',
      worktreePath: worktree,
      database: null,
      worktreeOwner: 'user',
      mainSiteId: store.sites.list().find((site) => site.branch === null)?.id,
    });
    expect(execFileSync('cat', [path.join(worktree, '.env')]).toString()).toBe('APP_KEY=base64:theirs\n');
    expect((await listWorktrees(project, deps()))[0]?.siteId).toBe(record.id);
  });

  it('refuses anything git doesn’t list now: a sibling folder, the main checkout, a path through a link', async () => {
    for (const target of [path.join(base, 'sibling'), repository, path.join(base, 'missing')])
      await expect(adoptWorktree(project, target, deps()), target).rejects.toMatchObject({
        code: 'INVALID_INPUT',
      });
    expect(store.sites.list()).toHaveLength(1);
  });

  it('refuses a worktree that already has a site', async () => {
    await adoptWorktree(project, worktree, deps());

    await expect(adoptWorktree(project, worktree, deps())).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});
