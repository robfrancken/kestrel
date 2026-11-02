import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { findGit, gitEnv, rawBlobOptions, runGit } from '#core/util/local-git';

// The user's git, as every applet runs it (WP 5.20 PR 7; briefs/sync-plan.md changes 5 and 6): found on absolute PATH
// folders only, with no GIT_* variable from the user's environment but GIT_SSH and GIT_SSH_COMMAND, never a prompt,
// aborted on a signal, and with every filter driver switched off where a blob must stay as committed.

const posix = process.platform !== 'win32';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const temp = (): string => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-local-git-')));
  dirs.push(dir);
  return dir;
};
const missing = () => new Error('git missing');

describe('findGit', () => {
  it.runIf(posix)('a relative PATH entry is never searched', () => {
    const cwd = temp();
    mkdirSync(path.join(cwd, 'bin'));
    writeFileSync(path.join(cwd, 'bin', 'git'), '#!/bin/sh\n');
    chmodSync(path.join(cwd, 'bin', 'git'), 0o755);
    const previous = process.cwd();
    process.chdir(cwd);
    try {
      expect(findGit('linux', { pathEnv: 'bin', home: cwd, extraDirs: [] })).toBeNull();
      expect(findGit('linux', { pathEnv: path.join(cwd, 'bin'), home: cwd, extraDirs: [] })).toBe(
        path.join(cwd, 'bin', 'git'),
      );
    } finally {
      process.chdir(previous);
    }
  });
});

describe('gitEnv', () => {
  it('drops every GIT_* variable but GIT_SSH and GIT_SSH_COMMAND, and turns prompts and system attributes off', () => {
    const env = gitEnv({
      PATH: '/usr/bin',
      GIT_DIR: '/elsewhere/.git',
      GIT_WORK_TREE: '/elsewhere',
      GIT_INDEX_FILE: '/elsewhere/index',
      GIT_CONFIG_PARAMETERS: "'core.hooksPath'='/evil'",
      GIT_CONFIG_COUNT: '1',
      GIT_SSH: '/usr/bin/ssh',
      GIT_SSH_COMMAND: 'ssh -i key',
      git_dir: '/also/elsewhere',
    });
    expect(
      Object.keys(env)
        .filter((key) => key.toUpperCase().startsWith('GIT_'))
        .sort(),
    ).toEqual([
      'GIT_ATTR_NOSYSTEM',
      'GIT_LFS_SKIP_SMUDGE',
      'GIT_SSH',
      'GIT_SSH_COMMAND',
      'GIT_TERMINAL_PROMPT',
    ]);
    expect(env).toMatchObject({
      PATH: '/usr/bin',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ATTR_NOSYSTEM: '1',
      GCM_INTERACTIVE: 'never',
      GIT_SSH: '/usr/bin/ssh',
    });
  });
});

describe('runGit', () => {
  it('returns stdout and stderr', async () => {
    const binary = findGit();
    if (binary === null) return;
    const result = await runGit(binary, ['rev-parse', '--git-dir'], temp(), {
      timeoutMs: 15_000,
      maxBuffer: 1024 * 1024,
      missing,
    });
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/not a git repository/i);
  });

  it.runIf(posix)('aborts on signal', async () => {
    const dir = temp();
    const slow = path.join(dir, 'git');
    writeFileSync(slow, '#!/bin/sh\nsleep 30\n');
    chmodSync(slow, 0o755);
    const controller = new AbortController();
    const started = Date.now();
    const run = runGit(slow, ['status'], dir, {
      timeoutMs: 60_000,
      maxBuffer: 1024,
      missing,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 50);
    await expect(run).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(5000);
  });
});

describe('rawBlobOptions', () => {
  it('turns off clean, smudge and process for every driver', async () => {
    const binary = findGit();
    if (binary === null) return;
    const repo = temp();
    execFileSync(binary, ['init', '-q', repo]);
    execFileSync(binary, ['-C', repo, 'config', 'filter.crypt.clean', 'encrypt']);
    execFileSync(binary, ['-C', repo, 'config', 'filter.lfs.process', 'git-lfs filter-process']);
    const options = await rawBlobOptions(binary, repo, { env: gitEnv() });
    for (const driver of ['crypt', 'lfs'])
      for (const key of ['clean=', 'smudge=', 'process=', 'required=false'])
        expect(options).toContain(`filter.${driver}.${key}`);
    expect(options).toEqual(expect.arrayContaining(['core.autocrlf=false', 'core.eol=lf']));
  });

  it('reads the repository it is given, and fails on a config git can’t read', async () => {
    const binary = findGit();
    if (binary === null) return;
    const repo = temp();
    execFileSync(binary, ['init', '-q', repo]);
    execFileSync(binary, ['-C', repo, 'config', 'filter.crypt.clean', 'encrypt']);
    // From another folder, pinned to the repository's .git.
    const options = await rawBlobOptions(binary, temp(), { env: gitEnv(), gitDir: path.join(repo, '.git') });
    expect(options).toContain('filter.crypt.clean=');
    writeFileSync(path.join(repo, '.git', 'config'), '[core\n\tbroken');
    await expect(
      rawBlobOptions(binary, repo, { env: gitEnv(), gitDir: path.join(repo, '.git') }),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED' });
  });

  it('refuses a driver whose name -c can’t name', async () => {
    const binary = findGit();
    if (binary === null) return;
    const repo = temp();
    execFileSync(binary, ['init', '-q', repo]);
    writeFileSync(
      path.join(repo, '.git', 'config'),
      '[core]\n\trepositoryformatversion = 0\n[filter "a=b"]\n\tclean = x\n',
    );
    await expect(rawBlobOptions(binary, repo, { env: gitEnv() })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
