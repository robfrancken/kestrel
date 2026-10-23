import { describe, expect, it } from 'vitest';

import { commitFacts, replacedPath, type TreeEntry } from '#core/applets/sites/branches/commit';

// Local sites design §9.2 and the security review of #305 (B1): before an update checks a commit out in a branch
// site's worktree, it reads the commit's tree. git switch replaces ignored files without a word, so a commit that
// tracks the site's .env or SQLite file, or turns one of their folders into a link, would hand the update the main
// checkout's secrets or database. Names are compared as macOS and Windows do, without case. What the update installs
// and builds is read from the same commit.

const COMMIT = 'c'.repeat(40);
const FILE = '100644';
const LINK = '120000';
const TREE = '040000';

const entry = (mode: string, name: string): TreeEntry => ({ mode, name });

/** A commit's tree, by folder ('' is the top), and its files' text. */
function fakeGit(tree: Record<string, TreeEntry[] | null>, blobs: Record<string, string> = {}) {
  const listed: string[] = [];
  return {
    listed,
    git: {
      entries: (_cwd: string, commit: string, folder: string) => {
        expect(commit).toBe(COMMIT);
        listed.push(folder);
        return Promise.resolve(folder in tree ? (tree[folder] ?? null) : []);
      },
      show: (_cwd: string, commit: string, file: string) => {
        expect(commit).toBe(COMMIT);
        return Promise.resolve(blobs[file] ?? null);
      },
    },
  };
}

const KEEP = ['.env', 'database/database.sqlite'];

describe('replacedPath', () => {
  it('passes a commit that tracks neither file and keeps their folder a folder', async () => {
    const { git } = fakeGit({
      '': [entry(FILE, 'artisan'), entry(TREE, 'database'), entry(FILE, '.env.example')],
      database: [entry(FILE, '.gitignore'), entry(TREE, 'migrations')],
    });
    expect(await replacedPath(git, '/w', COMMIT, KEEP)).toBeNull();
  });

  it('refuses a commit that tracks the .env, as a link or a file, in any case', async () => {
    for (const tracked of [
      entry(LINK, '.env'),
      entry(FILE, '.env'),
      entry(LINK, '.ENV'),
      entry(TREE, '.Env'),
    ]) {
      const { git } = fakeGit({ '': [entry(TREE, 'database'), tracked] });
      expect(await replacedPath(git, '/w', COMMIT, KEEP), tracked.name).toBe('.env');
    }
  });

  it('refuses a commit that tracks the SQLite file, or makes its folder a link or a file', async () => {
    const cases: Record<string, TreeEntry[] | null>[] = [
      { '': [entry(TREE, 'database')], database: [entry(LINK, 'database.sqlite')] },
      { '': [entry(TREE, 'Database')], Database: [entry(FILE, 'DATABASE.sqlite')] },
      { '': [entry(LINK, 'database')] },
      { '': [entry(LINK, 'DataBase')] },
      { '': [entry(FILE, 'database')] },
      // Two folders git keeps apart are one on a case-insensitive disk: each is checked.
      { '': [entry(TREE, 'database'), entry(TREE, 'DATABASE')], DATABASE: [entry(LINK, 'database.sqlite')] },
    ];
    for (const tree of cases) {
      const { git } = fakeGit(tree);
      expect(await replacedPath(git, '/w', COMMIT, KEEP), JSON.stringify(tree)).toBe(
        'database/database.sqlite',
      );
    }
  });

  it('checks every folder between the worktree and the file, and lists each only once', async () => {
    const nested = ['apps/web/.env', 'apps/web/database/database.sqlite'];
    const linked = fakeGit({ '': [entry(TREE, 'apps')], apps: [entry(LINK, 'web')] });
    expect(await replacedPath(linked.git, '/w', COMMIT, nested)).toBe('apps/web/.env');

    const clean = fakeGit({
      '': [entry(TREE, 'apps')],
      apps: [entry(TREE, 'web')],
      'apps/web': [entry(TREE, 'database')],
      'apps/web/database': [],
    });
    expect(await replacedPath(clean.git, '/w', COMMIT, nested)).toBeNull();
    expect(clean.listed).toEqual(['', 'apps', 'apps/web', 'apps/web/database']);
  });

  it('refuses when git can’t list a folder of the commit', async () => {
    const { git } = fakeGit({ '': null });
    expect(await replacedPath(git, '/w', COMMIT, KEEP)).toBe('.env');
  });
});

describe('commitFacts', () => {
  const laravel = JSON.stringify({ require: { php: '^8.3', 'laravel/framework': '^12.0' } });
  const vite = JSON.stringify({
    scripts: { dev: 'vite', build: 'vite build' },
    devDependencies: { vite: '^7' },
  });

  it('reads a Laravel app with Composer, npm and Vite from the commit’s own files', async () => {
    const { git } = fakeGit(
      {
        '': [
          entry(FILE, 'artisan'),
          entry(FILE, 'composer.json'),
          entry(FILE, 'package.json'),
          entry(FILE, 'package-lock.json'),
        ],
      },
      { 'composer.json': laravel, 'package.json': vite },
    );
    expect(await commitFacts(git, '/w', COMMIT, '')).toEqual({
      laravel: true,
      packageManager: 'npm',
      vite: true,
      composer: true,
      jsLock: true,
    });
  });

  it('reads the site’s folder in the commit, and never a link committed in place of a file', async () => {
    const { git } = fakeGit(
      {
        'apps/web': [
          entry(FILE, 'artisan'),
          entry(LINK, 'composer.json'),
          entry(FILE, 'package.json'),
          entry(FILE, 'pnpm-lock.yaml'),
        ],
      },
      { 'apps/web/composer.json': laravel, 'apps/web/package.json': vite },
    );
    expect(await commitFacts(git, '/w', COMMIT, 'apps/web')).toEqual({
      laravel: false,
      packageManager: 'pnpm',
      vite: true,
      composer: false,
      jsLock: true,
    });
  });

  it('is null when git can’t list the commit', async () => {
    const { git } = fakeGit({ '': null });
    expect(await commitFacts(git, '/w', COMMIT, '')).toBeNull();
  });
});
