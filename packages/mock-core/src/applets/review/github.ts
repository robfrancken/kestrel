import {
  DEFAULT_CHECK_NAME,
  ReviewSectionSchema,
  repoSlug,
  reviewChecklists,
  suiteError,
  type BaseChecklists,
  type RepoRef,
  type ReviewSection,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';

// The mock's GitHub (review design §5.2): acme/shop with four open pull requests and a project file per base ref,
// acme/blog with none, acme/legacy without the App installed, and acme/limits over its rate limit. What it posts is
// kept here too. Fixed behaviours the browser specs rely on:
// - #128 and #131 ask for the user's review; #134 is the user's own; #131 comes from a fork; #132 is a draft;
// - #131 was approved two commits ago (seeded in the `review` scenario, state.ts);
// - #132's head moves as soon as a session starts on it, as if someone pushed right after;
// - the first check run on #131 fails, so the sign-off is partial and Retry the rest posts it;
// - #134's base, release/1.x, has an invalid checklist, so the built-in one is used.

export const MOCK_HOST = 'github.com';

/** A commit id from a short hex prefix: sha('3f2a1c0') shows as 3f2a1c0. */
export const sha = (prefix: string): string => prefix.padEnd(40, '0');

export interface MockPull {
  number: number;
  title: string;
  author: { login: string; association: string };
  headRef: string;
  headSha: string;
  baseRef: string;
  fork: boolean;
  draft: boolean;
  ageMinutes: number;
  reviewRequested: boolean;
  body: string;
  commits: number;
  changedFiles: number;
  /** The head the pull request moves to once a session starts on it. */
  pushOnStart?: string;
}

interface MockRepo {
  name: string;
  defaultBranch: string;
  canPush: boolean;
  installed: boolean;
  rateLimited: boolean;
  pulls: MockPull[];
  /** Project file `review` sections by ref; refs without one have no project file. */
  sections: Record<string, unknown>;
}

const SHOP_SECTION: ReviewSection = {
  check: 'QA',
  checklists: [
    {
      id: 'smoke',
      name: 'Smoke test',
      default: true,
      steps: [
        'Sign in as the seeded admin',
        {
          id: 'refunds',
          title: 'Refund two orders at once',
          detail: 'Orders 1001 and 1002 are seeded as paid.',
          paths: ['app/Refunds/**', 'resources/views/refunds/**'],
        },
        'Totals update without a reload',
        "A refunded order shows in the customer's history",
        'The refund email is queued',
        'Partial refunds keep the order open',
        "Nothing changes for orders that weren't paid",
      ],
    },
    {
      id: 'design',
      name: 'Design review',
      check: 'Design',
      steps: ['Spacing matches the mock-up', 'Dark mode reads well'],
    },
  ],
};

function fixtureRepos(): MockRepo[] {
  return [
    {
      name: 'shop',
      defaultBranch: 'main',
      canPush: true,
      installed: true,
      rateLimited: false,
      sections: {
        main: SHOP_SECTION,
        'release/1.x': { checklists: [{ id: 'smoke', name: 'Smoke test', steps: [] }] },
      },
      pulls: [
        {
          number: 128,
          title: 'Add bulk refunds',
          author: { login: 'ana-dev', association: 'MEMBER' },
          headRef: 'feature/refunds',
          headSha: sha('3f2a1c0'),
          baseRef: 'main',
          fork: false,
          draft: false,
          ageMinutes: 120,
          reviewRequested: true,
          body: 'Adds **Refund selected** to the orders list.\n\n- [ ] Refunds two orders at once\n- [ ] Sends one email per order',
          commits: 4,
          changedFiles: 12,
        },
        {
          number: 131,
          title: 'Fix VAT rounding',
          author: { login: 'bob', association: 'CONTRIBUTOR' },
          headRef: 'fix/vat-rounding',
          headSha: sha('9b8e7d1'),
          baseRef: 'main',
          fork: true,
          draft: false,
          ageMinutes: 1_440,
          reviewRequested: true,
          body: 'Rounds VAT per line, then sums, as HMRC asks.',
          commits: 3,
          changedFiles: 2,
        },
        {
          number: 132,
          title: 'New invoice PDF',
          author: { login: 'cy', association: 'MEMBER' },
          headRef: 'feature/invoice-pdf',
          headSha: sha('a1b2c3d'),
          baseRef: 'main',
          fork: false,
          draft: true,
          ageMinutes: 4_320,
          reviewRequested: false,
          body: '',
          commits: 7,
          changedFiles: 18,
          pushOnStart: sha('d4c3b2a'),
        },
        {
          number: 134,
          title: 'Show stock on the product page',
          author: { login: 'ana', association: 'OWNER' },
          headRef: 'feature/stock',
          headSha: sha('c0ffee1'),
          baseRef: 'release/1.x',
          fork: false,
          draft: false,
          ageMinutes: 300,
          reviewRequested: false,
          body: 'Shows "In stock" or "Back soon" under the price.',
          commits: 1,
          changedFiles: 3,
        },
      ],
    },
    {
      name: 'blog',
      defaultBranch: 'main',
      canPush: false,
      installed: true,
      rateLimited: false,
      sections: {},
      pulls: [],
    },
    {
      name: 'legacy',
      defaultBranch: 'master',
      canPush: true,
      installed: false,
      rateLimited: false,
      sections: {},
      pulls: [],
    },
    {
      name: 'limits',
      defaultBranch: 'main',
      canPush: true,
      installed: true,
      rateLimited: true,
      sections: {},
      pulls: [],
    },
  ];
}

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
