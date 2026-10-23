import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { MAX_BRANCH_REFS } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { gitQueries, type GitQueries } from '#core/applets/sites/branches/git';
import { branchRefs, branchRefsFrom } from '#core/applets/sites/branches/refs';
import { createMemoryStore } from '#core/store/memory';

// The Run branch dialog's suggestions (sites.branches.refs, ROB-164): the repository's branches and origin's, read
// with git for-each-ref and no fetch, every name a branch name, each list capped.

const ROOT = path.join('/code', 'shop');

describe('the branches a run can use', () => {
  it("splits local branches from origin's, most recent first, and lists a branch once", () => {
    expect(
      branchRefsFrom([
        'refs/remotes/origin/feature-y',
        'refs/heads/feature-x',
        'refs/remotes/origin/feature-x',
        'refs/heads/main',
        'refs/remotes/origin/HEAD',
        'refs/remotes/origin/main',
        'refs/remotes/origin/release/2.4',
      ]),
    ).toEqual({ local: ['feature-x', 'main'], remote: ['feature-y', 'release/2.4'] });
  });

  it('leaves out what is not a branch name, and what is under another remote or namespace', () => {
    expect(
      branchRefsFrom([
        'refs/heads/-b',
        'refs/heads/a..b',
        'refs/heads/ok',
        'refs/remotes/origin/--upload-pack=sh',
        'refs/remotes/upstream/elsewhere',
        'refs/tags/v1',
        `refs/heads/${'x'.repeat(257)}`,
        '',
      ]),
    ).toEqual({ local: ['ok'], remote: [] });
  });

  it('keeps at most MAX_BRANCH_REFS of each, the first ones', () => {
    const names = Array.from({ length: MAX_BRANCH_REFS + 5 }, (_, i) => `b${i}`);
    const refs = branchRefsFrom([
      ...names.map((name) => `refs/heads/${name}`),
      ...names.map((name) => `refs/remotes/origin/r-${name}`),
    ]);
    expect(refs.local).toEqual(names.slice(0, MAX_BRANCH_REFS));
    expect(refs.remote).toHaveLength(MAX_BRANCH_REFS);
    expect(refs.remote[0]).toBe('r-b0');
  });

  it("doesn't list a branch of origin's that is local, even past the local cap", () => {
    const names = Array.from({ length: MAX_BRANCH_REFS + 1 }, (_, i) => `b${i}`);
    const refs = branchRefsFrom([
      ...names.map((name) => `refs/heads/${name}`),
      `refs/remotes/origin/${names.at(-1)}`,
    ]);
    expect(refs.remote).toEqual([]);
  });
});

describe("a Project's branches", () => {
  function setup(topLevel: string | null = ROOT) {
    const store = createMemoryStore();
    const project = store.projects.insert({
      rootPath: ROOT,
      data: {
        name: 'shop',
        color: null,
        environments: [],
        detected: {
          laravel: true,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: null,
      },
    });
    const read: string[] = [];
    const unused = () => Promise.reject(new Error('not used'));
    const git: GitQueries = {
      topLevel: (cwd) => Promise.resolve(topLevel !== null && cwd.startsWith(topLevel) ? topLevel : null),
      commit: unused,
      subject: unused,
      originUrl: unused,
      worktrees: unused,
      dirty: unused,
      branches: (cwd) => {
        read.push(cwd);
        return Promise.resolve(['refs/heads/main', 'refs/remotes/origin/feature-y']);
      },
      entries: unused,
      show: unused,
    };
    const deps = { store, git, realpath: (file: string) => Promise.resolve(file) };
    return { store, deps, read, projectId: project.id };
  }

  it("reads the repository the main site's folder is in", async () => {
    const { store, deps, read, projectId } = setup();
    store.sites.insert({
      name: 'shop',
      slug: 'shop',
      rootPath: path.join(ROOT, 'app'),
      projectId,
      environmentKey: null,
      phpSetting: '',
      processes: {},
      branch: null,
    });
    expect(await branchRefs(projectId, deps)).toEqual({ local: ['main'], remote: ['feature-y'] });
    expect(read).toEqual([ROOT]);
  });

  it("has none when the Project's folder isn't in a git repository", async () => {
    const { deps, read, projectId } = setup(null);
    expect(await branchRefs(projectId, deps)).toEqual({ local: [], remote: [] });
    expect(read).toEqual([]);
  });

  it('refuses a Project that does not exist', async () => {
    const { deps } = setup();
    await expect(branchRefs('nope', deps)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasGit)('git for-each-ref on a repository', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("lists the branches and origin's remote-tracking branches, newest commit first, and fetches nothing", async () => {
    const base = mkdtempSync(path.join(tmpdir(), 'suite-branch-refs-'));
    dirs.push(base);
    const root = path.join(base, 'shop');
    const git = (date: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=Test', ...args], {
        cwd: base,
        env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
        stdio: 'ignore',
      });
    const day = '2026-01-01T00:00:00Z';
    git(day, 'init', '-q', '-b', 'main', root);
    git(day, '-C', root, 'commit', '-q', '--allow-empty', '-m', 'First');
    git(day, '-C', root, 'branch', 'old');
    git('2026-02-01T00:00:00Z', '-C', root, 'commit', '-q', '--allow-empty', '-m', 'Second');
    git(day, '-C', root, 'update-ref', 'refs/remotes/origin/feature-y', 'HEAD');
    git(day, '-C', root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/feature-y');
    git(day, '-C', root, 'update-ref', 'refs/remotes/upstream/elsewhere', 'HEAD');
    git(day, '-C', root, 'tag', 'v1');
    // An origin that can't be reached: the list comes from the refs alone.
    git(day, '-C', root, 'remote', 'add', 'origin', path.join(base, 'missing.git'));

    const refs = await gitQueries('git').branches(root);
    expect(refs.slice(-1)).toEqual(['refs/heads/old']);
    expect([...refs].sort()).toEqual([
      'refs/heads/main',
      'refs/heads/old',
      'refs/remotes/origin/HEAD',
      'refs/remotes/origin/feature-y',
    ]);
  });
});
