import {
  DEFAULT_CHECK_NAME,
  parseRepoText,
  ReviewSectionSchema,
  repoSlug,
  reviewChecklists,
  suiteError,
  type BaseChecklists,
  type RepoRef,
  type ReviewSection,
} from '@suite/contracts';

import { projectFileAt, projectRecord } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import {
  fixtureRepos,
  gitlabFixtureRepos,
  MOCK_GITLAB_HOST,
  MOCK_HOST,
  sha,
  type MockPull,
  type MockRecord,
  type MockRepo,
  type MockReview,
} from '#mock-core/fixtures/review';

// The mock's GitHub (review design §5.2): acme/shop with four open pull requests and a project file per base ref,
// acme/blog with none, acme/legacy without the App installed, and acme/limits over its rate limit. What it posts is
// kept here too. Fixed behaviours the browser specs rely on:
// - #128 and #131 ask for the user's review; #134 is the user's own; #131 comes from a fork; #132 is a draft;
// - #131 was approved two commits ago (seeded in the `review` scenario, state.ts);
// - #132's head moves as soon as a session starts on it, as if someone pushed right after;
// - the first check run on #131 fails, so the sign-off is partial and Retry the rest posts it;
// - #134's base, release/1.x, has an invalid checklist, so the built-in one is used.
// Review Phase 2 (fixtures/review.ts): #131's two new commits touch the refunds step; acme/docs' #12 was retargeted
// after ana's Approve; #120 merged as e1e2e3f with an approval; each sign-off the mock posts lands in its repository's
// records and reviews, so the gate sees it.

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
    github = {
      repos: [...fixtureRepos(), ...gitlabFixtureRepos()],
      posted: 0,
      comments: new Map(),
      failedCheckRuns: new Set(),
    };
    stores.set(mock, github);
  }
  return github;
}

export const pullKey = (repository: RepoRef, number: number): string => `${repoSlug(repository)}#${number}`;

/** Review Phase 3 plan §6.7: a GitLab merge request's page is `…/-/merge_requests/<n>`. */
export const isGitLab = (repository: Pick<RepoRef, 'host'>): boolean => repository.host === MOCK_GITLAB_HOST;

export const pullUrl = (repository: RepoRef, number: number): string =>
  isGitLab(repository)
    ? `https://${repository.host}/${repoSlug(repository)}/-/merge_requests/${number}`
    : `https://${repository.host}/${repoSlug(repository)}/pull/${number}`;

const refOf = (r: MockRepo): RepoRef => ({
  host: r.host ?? MOCK_HOST,
  owner: r.owner ?? 'acme',
  name: r.name,
});

/** The repository, refusing as GitHub would: NOT_FOUND, REMOTE_FORBIDDEN (App not installed), RATE_LIMITED. */
export function repo(mock: MockState, repository: RepoRef): MockRepo {
  const found = mockGitHub(mock).repos.find((r) => {
    const ref = refOf(r);
    return ref.host === repository.host && ref.owner === repository.owner && ref.name === repository.name;
  });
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

/** The repositories the App's installation reaches on `host` (GitLab: the projects the user is a member of). */
export function installedRepos(mock: MockState, host: string = MOCK_HOST): RepoRef[] {
  return mockGitHub(mock)
    .repos.filter((r) => r.installed)
    .map(refOf)
    .filter((r) => r.host === host);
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

/** A commit as people read it: 3f2a1c0. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/** When a record or review was made, from its age at the mock's clock. */
export const madeAt = (mock: MockState, item: { ageMinutes: number }): string =>
  new Date(mock.now().getTime() - item.ageMinutes * 60_000).toISOString();

/** Records a posted check run or status, and a posted review, as GitHub would keep them (newest last). */
export function recordPosted(
  mock: MockState,
  repository: RepoRef,
  item: { record?: Omit<MockRecord, 'ageMinutes'>; review?: Omit<MockReview, 'ageMinutes'> },
): void {
  const found = repo(mock, repository);
  if (item.record) (found.records ??= []).push({ ...item.record, ageMinutes: 0 });
  if (item.review) (found.reviews ??= []).push({ ...item.review, ageMinutes: 0 });
}

/** The Project's file `review` section, when its file reads. */
export function projectReviewSection(mock: MockState, projectId: string): ReviewSection | undefined {
  const file = projectFileAt(mock, projectRecord(mock, projectId).rootPath);
  return file.state === 'ok' ? (file.file['review'] as ReviewSection | undefined) : undefined;
}

/** A Project's repository: its `review.repository`, else its git remote; NOT_FOUND with neither (review design §3.3). */
export function projectRepository(mock: MockState, projectId: string): RepoRef {
  const section = projectReviewSection(mock, projectId);
  const source =
    typeof section?.repository === 'string'
      ? section.repository
      : (projectRecord(mock, projectId).detected.gitRemote ?? undefined);
  if (source === undefined) throw suiteError('NOT_FOUND', 'This Project has no repository on a code host');
  const repository = parseRepoText(source);
  if (repository === null)
    throw suiteError('INVALID_INPUT', `${source} names no repository`, {
      data: { reason: 'notARepository' },
    });
  return repository;
}
