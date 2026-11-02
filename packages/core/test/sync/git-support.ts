import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { EgressPurpose } from '@suite/contracts';
import { afterAll, beforeAll } from 'vitest';

import { gitTransport, type GitTransport } from '#core/sync/git';
import { encodeFile } from '#core/sync/format';
import { findGit } from '#core/util/local-git';
import { MANIFEST, tempDir } from './harness';

// WP 5.20 PR 7: repositories for the git target's tests, with the user's own git. HOME points at an empty folder while
// they run, so the developer's ~/.gitconfig can't change what they see; a case that needs a global setting writes it
// there.

export const GIT = findGit();

/** HOME (and XDG_CONFIG_HOME) as an empty folder for the file's tests; returns it. */
export function isolatedHome(): { dir: string } {
  const home = { dir: '' };
  const saved = { HOME: process.env['HOME'], XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'] };
  beforeAll(() => {
    // Not tempDir: the harness removes those after each test, and HOME must last the file.
    home.dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-git-home-')));
    process.env['HOME'] = home.dir;
    process.env['XDG_CONFIG_HOME'] = path.join(home.dir, '.config');
  });
  afterAll(() => {
    rmSync(home.dir, { recursive: true, force: true });
    for (const [key, value] of Object.entries(saved))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  return home;
}

/** Runs the test's own git (not the target's), with a fixed identity. */
export function sh(cwd: string, ...args: string[]): string {
  return execFileSync(GIT!, args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@localhost',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@localhost',
    },
  });
}

/** An empty bare repository on branch main. */
export function bare(): string {
  const dir = tempDir('suite-git-remote-');
  sh(dir, 'init', '-q', '--bare', '-b', 'main');
  return dir;
}

/** A clone of `remote` tracking main; the first one gets a manifest to start the sync folder with. */
export function clone(remote: string, withManifest = false): string {
  const dir = tempDir('suite-git-clone-');
  sh(dir, 'clone', '-q', remote, '.');
  sh(dir, 'checkout', '-q', '-B', 'main');
  sh(dir, 'config', 'branch.main.remote', 'origin');
  sh(dir, 'config', 'branch.main.merge', 'refs/heads/main');
  if (withManifest) writeFileSync(path.join(dir, 'manifest.json'), encodeFile(MANIFEST));
  return dir;
}

/** A work tree on its own, with no remote. */
export function localRepo(withManifest = true): string {
  const dir = tempDir('suite-git-local-');
  sh(dir, 'init', '-q', '-b', 'main');
  if (withManifest) writeFileSync(path.join(dir, 'manifest.json'), encodeFile(MANIFEST));
  return dir;
}

/** Commits `files` straight to the remote's main from a scratch clone, as another git user would. */
export function pushRaw(
  remote: string,
  files: Record<string, string>,
  extra?: (dir: string) => void,
  /** Runs after `add -A`, for index entries the work tree can't hold (a submodule). */
  staged?: (dir: string) => void,
): void {
  const dir = tempDir('suite-git-raw-');
  sh(dir, 'clone', '-q', remote, '.');
  sh(dir, 'checkout', '-q', '-B', 'main');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  extra?.(dir);
  sh(dir, 'add', '-A');
  staged?.(dir);
  sh(dir, 'commit', '-q', '--no-verify', '-m', 'raw');
  sh(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
}

export interface RecordedEgress {
  allowed: { host: string; port?: number; purpose: EgressPurpose }[];
  noted: { host: string; purpose: EgressPurpose }[];
  revoked: number;
}

/** A gate that records what git's fetch and push register. */
export function recordingEgress(): RecordedEgress & Parameters<typeof gitTransport>[0]['egress'] {
  const record: RecordedEgress = { allowed: [], noted: [], revoked: 0 };
  return Object.assign(record, {
    allow(rule: { host: string; port?: number; purpose: EgressPurpose }) {
      record.allowed.push(rule);
      return { revoke: () => void record.revoked++ };
    },
    noteUse(target: { host: string }, purpose: EgressPurpose) {
      record.noted.push({ host: target.host, purpose });
    },
  });
}

/**
 * The git target's transport for the work tree `dir`. The tests' remotes are local bare repositories, which the git
 * target refuses (review of #526): `localRemotes` is the test-only seam that lets them through; `false` is production.
 */
export function transportFor(
  dir: string,
  egress: Parameters<typeof gitTransport>[0]['egress'] = null,
  binary = GIT!,
  localRemotes = true,
): GitTransport {
  return gitTransport({
    binary,
    root: { path: dir, realPath: dir },
    dataDir: tempDir('suite-git-data-'),
    egress,
    machineLabel: 'test computer',
    ...(localRemotes ? { allowLocalRemotesForTests: true } : {}),
  });
}
