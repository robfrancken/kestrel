import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ProjectEnvironment } from '@suite/contracts';

import type { RawCheckRun, RawCommitPull, RawReview, RawStatus } from '../github/api';
import { projectData, sha, TEST_CLIENT_ID, type Harness } from './fakes';

// What the gate's tests (review Phase 2 plan §3.7) build GitHub's answers from: a deployed commit D, the pull request
// #128 that produced it, its final head H, this App's check runs and the commit statuses on H, and its reviews.
// Everything happened at 08:00, two hours before the harness's clock.

export const D = sha('d');
export const H = sha('e');
export const OLDER = sha('c');
export const MERGE = sha('f');

const dirs: string[] = [];

/** Removes the Projects' folders; call it after each test. */
export function removeProjects(): void {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export const ENVIRONMENTS: ProjectEnvironment[] = [
  { key: 'production', name: 'Production', tag: 'production' },
  { key: 'staging', name: 'Staging', tag: 'staging' },
];

/**
 * A Project for acme/shop (its git remote) with no project file on disk, whose last good file has `review`, and a
 * `deploy` section when one is given.
 */
export function project(
  h: Harness,
  review: Record<string, unknown> = { check: 'QA' },
  gitRemote: string | null = 'git@github.com:acme/shop.git',
  deploy?: Record<string, unknown>,
): string {
  const rootPath = mkdtempSync(path.join(tmpdir(), 'suite-review-gate-'));
  dirs.push(rootPath);
  return h.store.projects.insert({
    rootPath,
    data: {
      ...projectData(gitRemote),
      environments: ENVIRONMENTS,
      lastGoodFile: {
        version: 1,
        name: 'shop',
        environments: ENVIRONMENTS,
        review,
        ...(deploy === undefined ? {} : { deploy }),
      },
    },
  }).id;
}

let ids = 0;

export const pull = (patch: Partial<RawCommitPull> = {}): RawCommitPull => ({
  number: 128,
  title: 'Add bulk refunds',
  url: 'https://github.com/acme/shop/pull/128',
  author: { login: 'bob', association: 'CONTRIBUTOR' },
  headRef: 'feature/refunds',
  headSha: H,
  baseRef: 'main',
  fork: false,
  draft: false,
  updatedAt: '2026-10-21T09:00:00.000Z',
  state: 'open',
  merged: false,
  mergeSha: null,
  ...patch,
});

export const merged = (patch: Partial<RawCommitPull> = {}): RawCommitPull =>
  pull({ state: 'closed', merged: true, mergeSha: MERGE, ...patch });

/** The marker a sign-off's check run ends with (plan §3.2), `<` and `>` escaped in the base. */
export const marker = (base: string, head: string): string =>
  `<!-- suite:review-check v1 base=${JSON.stringify(base).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')} head=${head} -->`;

/** This App's check run on H, its summary ending with the marker for `base` (none when null). */
export const run = (patch: Partial<RawCheckRun> = {}, base: string | null = 'main'): RawCheckRun => ({
  id: String(++ids),
  name: 'QA',
  headSha: H,
  conclusion: 'success',
  completedAt: '2026-10-21T08:00:00Z',
  url: `https://github.com/acme/shop/runs/${ids}`,
  appId: '4242',
  appClientId: TEST_CLIENT_ID,
  summary: base === null ? 'Signed off.' : `Signed off.\n\n${marker(base, patch.headSha ?? H)}`,
  ...patch,
});

/** A deploy section whose production environment ships `branch` (absent: the default) from `repository`. */
export const deploySection = (repository?: string, branch?: string): Record<string, unknown> => ({
  recipe: repository === undefined ? {} : { repository },
  environments: { production: { path: '/srv/shop', ...(branch === undefined ? {} : { branch }) } },
});

/** ana's APPROVED review on H; ana is a collaborator. */
export const review = (patch: Partial<RawReview> = {}): RawReview => ({
  id: String(++ids),
  login: 'ana',
  association: 'COLLABORATOR',
  bot: false,
  state: 'APPROVED',
  commitId: H,
  submittedAt: '2026-10-21T08:00:00Z',
  url: `https://github.com/acme/shop/pull/128#pullrequestreview-${ids}`,
  ...patch,
});

export const status = (patch: Partial<RawStatus> = {}): RawStatus => ({
  id: String(++ids),
  context: 'QA',
  state: 'success',
  description: '7 of 7 passed · base main',
  creator: 'ana',
  createdAt: '2026-10-21T08:00:00Z',
  ...patch,
});

/** What GitHub holds for commit `d`: the pull requests containing it, the runs and statuses on H, #128's reviews. */
export function github(
  h: Harness,
  found: { pulls?: RawCommitPull[]; runs?: RawCheckRun[]; statuses?: RawStatus[]; reviews?: RawReview[] },
  d = D,
): void {
  h.github.commitPullsOf.set(d, found.pulls ?? [pull()]);
  h.github.checkRunsOf.set(H, found.runs ?? []);
  h.github.statusesOf.set(H, found.statuses ?? []);
  h.github.reviewsOf.set(128, found.reviews ?? []);
}
