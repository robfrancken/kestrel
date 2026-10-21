import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { deployMetaDir } from '#core/applets/deploy/runner/layout';
import { buildStageScript } from '#core/applets/deploy/runner/script';
import { StageStreamParser } from '#core/applets/deploy/runner/stream';
import type { StageEvent, StageInput } from '#core/applets/deploy/runner/types';

// Review of #151: the mirror holds branches and tags only, and a deploy ref resolves only to a branch, a tag or a
// commit one of them contains. A code host's other refs (GitHub's refs/pull/*) never reach a release. The prepare
// stage runs here with this machine's bash and git against a local bare repository.

const posix = process.platform !== 'win32';
const root = mkdtempSync(join(tmpdir(), 'deploy-fetch-'));
const origin = join(root, 'origin.git');
const MARKER = 'fedcbafedcbafedcbafedcbafedcbafe';
let main = '';
let pull = '';
let count = 0;

const git = (args: string[], cwd = root): string =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

beforeAll(() => {
  if (!posix) return;
  const work = join(root, 'work');
  mkdirSync(work);
  git(['init', '-q', '-b', 'main'], work);
  writeFileSync(join(work, 'app.txt'), 'main\n');
  git(['add', '-A'], work);
  git(['commit', '-qm', 'Main'], work);
  git(['tag', 'v1'], work);
  main = git(['rev-parse', 'HEAD'], work);
  // A pull request's head: a commit on no branch or tag, published only as refs/pull/1/head.
  git(['checkout', '-q', '-b', 'contributor'], work);
  writeFileSync(join(work, 'app.txt'), 'from a pull request\n');
  git(['commit', '-qam', 'Untrusted change'], work);
  pull = git(['rev-parse', 'HEAD'], work);
  git(['clone', '-q', '--bare', work, origin]);
  git(['--git-dir', origin, 'update-ref', 'refs/pull/1/head', pull]);
  git(['--git-dir', origin, 'branch', '-q', '-D', 'contributor']);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function prepare(ref: string): { path: string; text: string } {
  count += 1;
  const path = join(root, `deploy${count}`);
  mkdirSync(path);
  const input: StageInput = {
    stage: 'prepare',
    deployId: `d${count}`,
    marker: MARKER,
    path,
    strategy: 'releases',
    recipe: {
      repository: origin,
      php: null,
      keepReleases: 5,
      shared: [],
      build: [],
      migrate: null,
      beforeSwitch: [],
      afterSwitch: [],
      healthCheck: null,
      timeoutMinutes: 5,
      steps: [],
    },
    environmentKey: 'staging',
    branch: 'main',
    ref,
    releaseId: null,
    sha: null,
    by: 'Tester',
    startedAt: '2026-10-21T10:00:00.000Z',
    migrationCount: 0,
  };
  return { path, text: buildStageScript(input).text };
}

function run(path: string, text: string): Promise<StageEvent[]> {
  const file = join(root, `stage${count}.sh`);
  writeFileSync(file, text);
  return new Promise((resolve) => {
    const child = spawn('bash', [file], { cwd: path, stdio: ['ignore', 'pipe', 'pipe'] });
    const parser = new StageStreamParser(MARKER);
    const events: StageEvent[] = [];
    child.stdout.on('data', (chunk: Buffer) => events.push(...parser.push(chunk)));
    child.stderr.on('data', (chunk: Buffer) => events.push(...parser.push(chunk)));
    child.on('close', () => resolve([...events, ...parser.end()]));
  });
}

const outcome = (events: StageEvent[]) => {
  const last = events.at(-1);
  return last?.type === 'stage' ? last.outcome : null;
};
const released = (events: StageEvent[]) =>
  events.flatMap((event) => (event.type === 'release' ? [event.sha] : []))[0];
const refsOf = (path: string): string[] =>
  git(['--git-dir', join(deployMetaDir(path, 'releases'), 'repo'), 'for-each-ref', '--format=%(refname)'])
    .split('\n')
    .filter(Boolean)
    .sort();

describe.runIf(posix)('the mirror and deploy refs', () => {
  it('deploys a branch, a full branch ref, a tag and a commit a branch contains', async () => {
    for (const ref of ['main', 'refs/heads/main', 'v1', 'refs/tags/v1', main]) {
      const { path, text } = prepare(ref);
      const events = await run(path, text);
      expect(outcome(events)?.result, ref).toBe('ok');
      expect(released(events), ref).toBe(main);
      expect(refsOf(path), ref).toEqual(['refs/heads/main', 'refs/tags/v1']);
    }
  }, 30_000);

  it("refuses a pull request's commit, which no branch or tag contains", async () => {
    const { path, text } = prepare(pull);
    const events = await run(path, text);
    expect(outcome(events)).toMatchObject({ result: 'failed', failedStep: 'fetch' });
    expect(released(events)).toBeUndefined();
  });

  it('never builds a script for another kind of ref', () => {
    for (const ref of ['refs/pull/1/head', 'refs/remotes/origin/main', 'refs/notes/commits'])
      expect(() => prepare(ref), ref).toThrow(/only branches, tags and commits/);
  });

  it("resets an older mirror's refspecs and drops the refs they fetched", async () => {
    const { path, text } = prepare(main);
    const repo = join(deployMetaDir(path, 'releases'), 'repo');
    mkdirSync(deployMetaDir(path, 'releases'), { recursive: true });
    git(['clone', '-q', '--mirror', origin, repo]);
    expect(refsOf(path)).toContain('refs/pull/1/head');
    // Even a SHA the old mirror holds is refused once nothing but the pull request's ref pointed at it.
    const refused = prepare(pull);
    git(['clone', '-q', '--mirror', origin, join(deployMetaDir(refused.path, 'releases'), 'repo')]);
    expect(outcome(await run(refused.path, refused.text))).toMatchObject({
      result: 'failed',
      failedStep: 'fetch',
    });
    expect(outcome(await run(path, text))?.result).toBe('ok');
    expect(refsOf(path)).toEqual(['refs/heads/main', 'refs/tags/v1']);
    expect(git(['--git-dir', repo, 'config', '--get-all', 'remote.origin.fetch']).split('\n')).toEqual([
      '+refs/heads/*:refs/heads/*',
      '+refs/tags/*:refs/tags/*',
    ]);
    expect(() => git(['--git-dir', repo, 'config', '--get', 'remote.origin.mirror'])).toThrow();
  }, 30_000);
});
