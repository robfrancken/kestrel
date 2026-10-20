import {
  DEFAULT_CHECK_NAME,
  ReviewSectionSchema,
  repoSlug,
  reviewChecklists,
  suiteError,
  type BaseChecklists,
  type RepoRef,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { fixtureRepos, MOCK_HOST, sha, type MockPull, type MockRepo } from '#mock-core/fixtures/review';

// The mock's GitHub (review design §5.2): acme/shop with four open pull requests and a project file per base ref,
// acme/blog with none, acme/legacy without the App installed, and acme/limits over its rate limit. What it posts is
// kept here too. Fixed behaviours the browser specs rely on:
// - #128 and #131 ask for the user's review; #134 is the user's own; #131 comes from a fork; #132 is a draft;
// - #131 was approved two commits ago (seeded in the `review` scenario, state.ts);
// - #132's head moves as soon as a session starts on it, as if someone pushed right after;
// - the first check run on #131 fails, so the sign-off is partial and Retry the rest posts it;
// - #134's base, release/1.x, has an invalid checklist, so the built-in one is used.

export interface MockGitHub {
  repos: MockRepo[];
  /** How many items were posted: the next one's id. */
  posted: number;
  /** The user's summary comment per pull request (`owner/name#n`). */
  comments: Map<string, { id: string; url: string }>;
  /** Pull requests whose first check run already failed. */
  failedCheckRuns: Set<string>;
}

const stores = new WeakMap<MockState, MockGitHub>();

export function mockGitHub(mock: MockState): MockGitHub {
  let github = stores.get(mock);
  if (!github) {
    github = { repos: fixtureRepos(), posted: 0, comments: new Map(), failedCheckRuns: new Set() };
    stores.set(mock, github);
  }
  return github;
}

export const pullKey = (repository: RepoRef, number: number): string => `${repoSlug(repository)}#${number}`;

export const pullUrl = (repository: RepoRef, number: number): string =>
  `https://${repository.host}/${repoSlug(repository)}/pull/${number}`;

/** The repository, refusing as GitHub would: NOT_FOUND, REMOTE_FORBIDDEN (App not installed), RATE_LIMITED. */
export function repo(mock: MockState, repository: RepoRef): MockRepo {
  const found =
    repository.host === MOCK_HOST && repository.owner === 'acme'
      ? mockGitHub(mock).repos.find((r) => r.name === repository.name)
      : undefined;
  if (!found) throw suiteError('NOT_FOUND', `${repoSlug(repository)} not found`, { detail: 'Not Found' });
  if (!found.installed)
    throw suiteError('REMOTE_FORBIDDEN', `The GitHub App isn't installed on ${repoSlug(repository)}`, {
      data: { reason: 'appNotInstalled', installUrl: 'https://github.com/apps/mock-app/installations/new' },
    });
  if (found.rateLimited) {
    const resetAt = new Date(mock.now().getTime() + 30 * 60_000).toISOString();
    throw suiteError('RATE_LIMITED', "GitHub's rate limit is used up", {
      data: { resetAt },
      retryable: true,
    });
  }
  return found;
}

export function pull(mock: MockState, repository: RepoRef, number: number): MockPull {
  const found = repo(mock, repository).pulls.find((p) => p.number === number);
  if (!found) throw suiteError('NOT_FOUND', `Pull request #${number} not found`, { detail: 'Not Found' });
  return found;
}

/** The repositories the App's installation reaches. */
export function installedRepos(mock: MockState): RepoRef[] {
  return mockGitHub(mock)
    .repos.filter((r) => r.installed)
    .map((r) => ({ host: MOCK_HOST, owner: 'acme', name: r.name }));
}

/** The base ref's checklists, read and normalised as the core does (RV4). */
export function baseChecklists(mock: MockState, repository: RepoRef, baseRef: string): BaseChecklists {
  const section = repo(mock, repository).sections[baseRef];
  const source = { ref: baseRef, sha: sha('f11e0') };
  if (section === undefined)
    return { checklists: [], check: DEFAULT_CHECK_NAME, source: null, problem: null };
  const parsed = ReviewSectionSchema.safeParse(section);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const message = `review.${issue.path.join('.')}: ${issue.message}`;
    return { checklists: [], check: DEFAULT_CHECK_NAME, source, problem: { message, line: null } };
  }
  const valid = parsed.data;
  return {
    checklists: reviewChecklists(valid),
    check: valid.check ?? DEFAULT_CHECK_NAME,
    source,
    problem: null,
  };
}

/** The next id GitHub would give a posted item. */
export function nextPostedId(mock: MockState): string {
  return String(2_000_000 + ++mockGitHub(mock).posted);
}
