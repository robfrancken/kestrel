import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  suiteError,
  type Account,
  type BroadcastEvent,
  type EventPayload,
  type RepoRef,
} from '@suite/contracts';

import type { NotificationInput } from '#core/notifications/service';
import { silentLogger } from '#core/server/logger';
import type { EventBus } from '#core/services';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore, ProjectRecordData, ReviewCaptureRow, ReviewFindingRow } from '#core/store/types';
import { createTimelineService } from '#core/timeline/service';
import type { ReviewAccounts, ReviewDeps } from '../deps';
import { GITHUB_CAPABILITIES } from '../github/client';
import type {
  GitHubApi,
  HostingCapabilities,
  PostedItem,
  RawBranch,
  RawBranchRules,
  RawCheckRun,
  RawCommit,
  RawCommitPull,
  RawComparison,
  RawPullDetail,
  RawReview,
  RawSearchPull,
  RawStatus,
} from '../github/api';
import { createReviewService, type ReviewService } from '../service';

// The review service's tests run on an in-memory GitHub (review design §5.2, 14.3): acme/shop with a few pull
// requests, project files per ref, and every post recorded. `failNext` makes one call reject. Review Phase 2 (PR 2):
// each new read answers from a field a test sets, and by default finds nothing. Review Phase 3 (PR 3): the same fake
// with GitLab's kind and capabilities stands in for GitLab's client, which arrives with PR 4.

export const shop: RepoRef = { host: 'github.com', owner: 'acme', name: 'shop' };
export const sha = (c: string): string => c.repeat(40);

export const ana: Account = {
  id: 'acc-ana',
  kind: 'github',
  host: 'github.com',
  login: 'ana',
  name: 'Ana',
  auth: 'app',
  state: 'ok',
  refreshExpiresAt: null,
  tokenExpiresAt: null,
  memoryOnly: false,
};

const pullOf = (number: number, patch: Partial<RawPullDetail> = {}): RawPullDetail => ({
  number,
  title: `Pull request ${number}`,
  url: `https://github.com/acme/shop/pull/${number}`,
  author: { login: 'bob', association: 'CONTRIBUTOR' },
  headRef: `feature/${number}`,
  headSha: sha('a'),
  baseRef: 'main',
  fork: false,
  draft: false,
  updatedAt: '2026-10-21T09:00:00.000Z',
  body: 'Adds things.',
  commits: 3,
  changedFiles: 5,
  state: 'open',
  merged: false,
  mergeSha: null,
  ...patch,
});

export const PROJECT_FILE = JSON.stringify({
  version: 1,
  environments: [{ key: 'local', name: 'Local', tag: 'local' }],
  review: {
    checklists: [
      {
        id: 'smoke',
        name: 'Smoke test',
        default: true,
        steps: ['Sign in as the seeded admin', { id: 'refunds', title: 'Refund two orders at once' }],
      },
      { id: 'design', name: 'Design review', check: 'Design', steps: ['Dark mode reads well'] },
    ],
  },
});

/** A Project record with no facts but its git remote. */
export const projectData = (gitRemote: string | null = null): ProjectRecordData => ({
  name: 'shop',
  color: null,
  environments: [{ key: 'local', name: 'Local', tag: 'local' }],
  detected: {
    laravel: false,
    phpConstraint: null,
    nodeEngines: null,
    gitRemote,
    defaultBranch: null,
    envDatabase: null,
  },
  lastGoodFile: null,
});

export interface Posted {
  kind: 'review' | 'checkRun' | 'status' | 'comment' | 'issue' | 'unapprove' | 'external';
  number?: number;
  sha?: string;
  data: Record<string, unknown>;
}

export interface FakeGitHub extends GitHubApi {
  pullRequests: RawPullDetail[];
  requested: number[];
  /** Project file text per ref. */
  files: Map<string, string>;
  canPush: boolean | null;
  admin: boolean | null;
  /** The repositories the App's installations reach. */
  installed: { items: RepoRef[]; truncated: boolean };
  /** WP 14.14a: what issueAccess answers. */
  issues: { enabled: boolean | null; permitted: boolean | null };
  defaultBranch: string;
  comments: { id: string; url: string; body: string; login: string; number: number }[];
  posts: Posted[];
  calls: string[];
  // Review Phase 2: what the new reads answer. Keys: `<from>...<to>` for comparisons, the branch or the SHA otherwise.
  comparisons: Map<string, RawComparison>;
  branchRulesOf: Map<string, RawBranchRules | null>;
  branches: Map<string, RawBranch>;
  commitPullsOf: Map<string, RawCommitPull[]>;
  /** Review Phase 3 (PR 5): the history the range walk reads, newest first. */
  history: RawCommit[];
  checkRunsOf: Map<string, RawCheckRun[]>;
  statusesOf: Map<string, RawStatus[]>;
  /** 2.74.0: the logins that may write to the repository. */
  writers: Set<string>;
  reviewsOf: Map<number, RawReview[]>;
  /** Whether a pull request has more reviews than the client reads (ten full pages). */
  reviewsTruncated: boolean;
  searched: RawSearchPull[];
  rateLimits: Map<string, { remaining: number; resetAt: string }>;
  /** The next call of this method rejects with `error`. */
  failNext(method: keyof GitHubApi, error: unknown): void;
}

export function fakeGitHub(
  host: Pick<GitHubApi, 'kind' | 'capabilities'> = { kind: 'github', capabilities: GITHUB_CAPABILITIES },
): FakeGitHub {
  let ids = 1000;
  const failures = new Map<string, unknown>();
  /** Records the call, then answers (or rejects once, after failNext), asynchronously as GitHub would. */
  const answer = <T>(method: keyof GitHubApi, respond: () => T): Promise<T> =>
    Promise.resolve().then(() => {
      fake.calls.push(method);
      if (failures.has(method)) {
        const error = failures.get(method);
        failures.delete(method);
        throw error;
      }
      return respond();
    });
  const posted = (url: string | null): PostedItem => ({ id: String(++ids), url });
  const pullUrl = (number: number) => `https://github.com/acme/shop/pull/${number}`;
  const find = (number: number): RawPullDetail => {
    const found = fake.pullRequests.find((p) => p.number === number);
    if (!found) throw suiteError('NOT_FOUND', `Pull request ${number} not found`);
    return found;
  };
  const fake: FakeGitHub = {
    ...host,
    rulesPage: (repo) => `https://${repo.host}/${repo.owner}/${repo.name}/settings/rules`,
    pullRequests: [
      pullOf(128),
      pullOf(131, { fork: true, author: { login: 'cy', association: 'NONE' } }),
      pullOf(134, { author: { login: 'ana', association: 'MEMBER' }, baseRef: 'release/1.x' }),
    ],
    requested: [128],
    files: new Map([['main', PROJECT_FILE]]),
    canPush: true,
    admin: false,
    installed: { items: [shop], truncated: false },
    issues: { enabled: true, permitted: true },
    defaultBranch: 'main',
    comments: [],
    posts: [],
    calls: [],
    comparisons: new Map(),
    branchRulesOf: new Map(),
    branches: new Map(),
    commitPullsOf: new Map(),
    history: [],
    checkRunsOf: new Map(),
    statusesOf: new Map(),
    writers: new Set(),
    reviewsOf: new Map(),
    reviewsTruncated: false,
    searched: [],
    rateLimits: new Map(),
    failNext(method, error) {
      failures.set(method, error);
    },
    repository: () =>
      answer('repository', () => ({
        defaultBranch: fake.defaultBranch,
        canPush: fake.canPush,
        admin: fake.admin,
      })),
    installedRepositories: () =>
      answer('installedRepositories', () => ({
        items: [...fake.installed.items],
        truncated: fake.installed.truncated,
      })),
    // A detail is a RawPull too.
    pulls: () => answer('pulls', () => fake.pullRequests.map((p) => ({ ...p }))),
    reviewRequested: () => answer('reviewRequested', () => [...fake.requested]),
    pull: (_account, _repo, number) => answer('pull', () => ({ ...find(number) })),
    file: (_account, _repo, path, ref) =>
      answer('file', () => {
        fake.calls.push(`file:${path}@${ref}`);
        const text = fake.files.get(ref);
        return text === undefined ? null : { text, sha: `blob-${ref}` };
      }),
    createReview: (_account, _repo, number, review) =>
      answer('createReview', () => {
        const item = posted(null);
        fake.posts.push({ kind: 'review', number, sha: review.commitId, data: { ...review } });
        return { ...item, url: `${pullUrl(number)}#pullrequestreview-${item.id}` };
      }),
    createCheckRun: (_account, _repo, run) =>
      answer('createCheckRun', () => {
        const item = posted(null);
        fake.posts.push({ kind: 'checkRun', sha: run.headSha, data: { ...run } });
        return { ...item, url: `https://github.com/acme/shop/runs/${item.id}` };
      }),
    createStatus: (_account, _repo, sha, status) =>
      answer('createStatus', () => {
        fake.posts.push({ kind: 'status', sha, data: { ...status } });
        return posted(null);
      }),
    findMarkedComment: (_account, _repo, number, marker, login) =>
      answer('findMarkedComment', () => {
        const found = fake.comments.find(
          (c) => c.number === number && c.login === login && c.body.includes(marker),
        );
        return found ? { id: found.id, url: found.url, body: found.body } : null;
      }),
    upsertComment: (_account, _repo, number, comment) =>
      answer('upsertComment', () => {
        fake.posts.push({ kind: 'comment', number, data: { ...comment } });
        if (comment.id !== null) {
          const found = fake.comments.find((c) => c.id === comment.id)!;
          found.body = comment.body;
          return { id: found.id, url: found.url };
        }
        const id = String(++ids);
        const url = `${pullUrl(number)}#issuecomment-${id}`;
        fake.comments.push({ id, url, body: comment.body, login: 'ana', number });
        return { id, url };
      }),
    issueAccess: () => answer('issueAccess', () => ({ ...fake.issues })),
    createIssue: (_account, repo, issue) =>
      answer('createIssue', () => {
        fake.posts.push({ kind: 'issue', data: { ...issue } });
        const id = String(++ids);
        return { id, url: `https://${repo.host}/${repo.owner}/${repo.name}/issues/${id}` };
      }),
    compare: (_account, _repo, from, to) =>
      answer(
        'compare',
        () =>
          fake.comparisons.get(`${from}...${to}`) ?? {
            status: 'unknown',
            aheadBy: null,
            files: [],
            truncated: false,
          },
      ),
    branchRules: (_account, _repo, branch) =>
      answer('branchRules', () => fake.branchRulesOf.get(branch) ?? null),
    branch: (_account, _repo, name) =>
      answer('branch', () => {
        const found = fake.branches.get(name);
        if (!found) throw suiteError('NOT_FOUND', `Branch ${name} not found`);
        return found;
      }),
    commitPulls: (_account, _repo, commit) =>
      answer('commitPulls', () => fake.commitPullsOf.get(commit) ?? []),
    commits: (_account, _repo, from, max) =>
      answer('commits', () => {
        const start = fake.history.findIndex((commit) => commit.sha === from);
        if (start < 0) throw suiteError('NOT_FOUND', `Commit ${from} not found`);
        const commits = fake.history.slice(start, start + max);
        return { commits, truncated: start + max < fake.history.length };
      }),
    checkRuns: (_account, _repo, commit, name) =>
      answer('checkRuns', () => (fake.checkRunsOf.get(commit) ?? []).filter((run) => run.name === name)),
    statuses: (_account, _repo, commit) => answer('statuses', () => fake.statusesOf.get(commit) ?? []),
    canWrite: (_account, _repo, login) => answer('canWrite', () => fake.writers.has(login)),
    reviews: (_account, _repo, number) =>
      answer('reviews', () => ({
        items: fake.reviewsOf.get(number) ?? [],
        truncated: fake.reviewsTruncated,
      })),
    searchRequested: () => answer('searchRequested', () => [...fake.searched]),
    rateLimit: (accountId) => fake.rateLimits.get(accountId) ?? null,
    externalCheck: () => answer('externalCheck', () => null),
    respondExternalCheck: () => answer('respondExternalCheck', () => posted(null)),
    unapprove: (_account, _repo, number) =>
      answer('unapprove', () => {
        fake.posts.push({ kind: 'unapprove', number, data: {} });
      }),
  };
  return fake;
}

/** GitLab's capabilities (review Phase 3 plan §3.3.4), until PR 4's client has its own. */
const GITLAB_CAPABILITIES: HostingCapabilities = {
  checkRuns: false,
  appIdentity: false,
  installations: false,
  approvalPinnedToHead: true,
  externalChecks: true,
  requestChanges: false,
};

/** The in-memory code host with GitLab's kind and capabilities. */
export const fakeGitLab = (): FakeGitHub => fakeGitHub({ kind: 'gitlab', capabilities: GITLAB_CAPABILITIES });

/** The App client ID an App sign-in used, as the fake GitHub's own check runs name it. */
export const TEST_CLIENT_ID = 'Iv1.test';

export interface FakeAccounts extends ReviewAccounts {
  accounts: Account[];
  /** What appClientId answers for an App sign-in. */
  clientId: string | null;
}

export function fakeAccounts(accounts: Account[] = [ana]): FakeAccounts {
  const fakes: FakeAccounts = {
    accounts,
    clientId: TEST_CLIENT_ID,
    list: () => accounts.map((a) => ({ ...a })),
    forHost: (kind, host) => accounts.find((a) => a.kind === kind && a.host === host) ?? null,
    appClientId: (accountId) =>
      accounts.find((a) => a.id === accountId)?.auth === 'app' ? fakes.clientId : null,
    request: () => Promise.reject(new Error('The review service calls GitHub only through GitHubApi')),
    onRemoved: () => () => undefined,
  };
  return fakes;
}

export interface Harness {
  service: ReviewService;
  /** What the review service handed the AI layer's suggester (plan §3.2.4), call by call. */
  suggested: { input: unknown; origin: unknown }[];
  store: AppStore;
  github: FakeGitHub;
  /** The GitLab-shaped fake, for a repository on a GitLab account's host (review Phase 3 plan §3.3.4). */
  gitlab: FakeGitHub;
  accounts: FakeAccounts;
  events: { event: BroadcastEvent; payload: unknown }[];
  clock: { now: Date };
  signal: AbortSignal;
  evidenceDir: string;
  /** What the service posted as notifications (review Phase 2 plan §3.3). */
  notifications: NotificationInput[];
  /** The service again, on the same store, GitHub and clock: what a restart of the core makes. */
  restarted(): ReviewService;
}

let harnesses = 0;

/** `evidenceDir` defaults to a folder nobody creates: only the evidence tests keep screenshots. */
export function harness(
  accounts: Account[] = [ana],
  evidenceDir = path.join(tmpdir(), `suite-review-harness-${process.pid}-${++harnesses}`),
): Harness {
  const clock = { now: new Date('2026-10-21T10:00:00.000Z') };
  let ids = 0;
  const store = createMemoryStore({ now: () => clock.now.toISOString() });
  const events: Harness['events'] = [];
  const bus: EventBus = {
    broadcast<E extends BroadcastEvent>(event: E, payload: EventPayload<E>) {
      events.push({ event, payload });
    },
    toOrigin() {},
  };
  const github = fakeGitHub();
  const gitlab = fakeGitLab();
  const fakes = fakeAccounts(accounts);
  const timeline = createTimelineService({ store, events: bus, logger: silentLogger, now: () => clock.now });
  const notifications: NotificationInput[] = [];
  /** What the review service handed the AI layer's suggester (plan §3.2.4). */
  const suggested: { input: unknown; origin: unknown }[] = [];
  const deps: ReviewDeps = {
    store,
    events: bus,
    logger: silentLogger,
    timeline,
    notifications: {
      post(input) {
        notifications.push(input);
        return { ...input, id: `ntf-${notifications.length}`, at: clock.now.toISOString(), read: false };
      },
    },
    accounts: fakes,
    hosting: (kind) => (kind === 'gitlab' ? gitlab : github),
    os: 'macOS 26',
    now: () => clock.now,
    newId: () => `id-${++ids}`,
    evidenceDir,
    suggester: {
      preview(input, origin) {
        suggested.push({ input, origin });
        return {
          hash: 'f'.repeat(64),
          provider: { id: 'p1', name: 'Anthropic', host: 'api.anthropic.com', local: false },
          model: 'claude',
          system: 'Suggest steps.',
          user: JSON.stringify(input),
          parts: [],
          estimatedTokens: 1,
          needsReview: true,
          blocked: null,
        };
      },
    },
  };
  return {
    service: createReviewService(deps),
    suggested,
    store,
    github,
    gitlab,
    accounts: fakes,
    events,
    clock,
    signal: new AbortController().signal,
    evidenceDir,
    notifications,
    restarted: () => createReviewService(deps),
  };
}

/** The `review.sessions.changed` reasons broadcast so far. */
export const sessionEvents = (h: Harness) =>
  h.events.filter((e) => e.event === 'review.sessions.changed').map((e) => e.payload);

/** A stored capture from the review window (review Phase 3 plan §3.1.6), empty unless `fields` fill it. */
export const captureRow = (
  session: { id: string; testedSha: string },
  stepId: string,
  fields: Partial<ReviewCaptureRow> = {},
): ReviewCaptureRow => ({
  id: `capture-${++captures}`,
  sessionId: session.id,
  stepId,
  evidenceId: null,
  sha: session.testedSha,
  url: '',
  console: [],
  network: [],
  dropped: { console: 0, network: 0 },
  counts: { console: 0, errors: 0, requests: 0, failed: 0 },
  bytes: 0,
  createdAt: '2026-10-28T10:00:00.000Z',
  ...fields,
});
let captures = 0;

/** WP 14.14a: a stored finding with nothing in it. */
export const findingRow = (
  session: { id: string; testedSha: string },
  stepId: string,
  fields: Partial<ReviewFindingRow> = {},
): ReviewFindingRow => ({
  id: `finding-${++findings}`,
  sessionId: session.id,
  stepId,
  sha: session.testedSha,
  title: 'Refunding fails',
  description: '',
  url: null,
  evidenceId: null,
  captureId: null,
  siteId: null,
  requests: [],
  requestsOmitted: 0,
  requestsInvalid: 0,
  diff: null,
  diffState: 'notTracked',
  posted: [],
  counts: { requests: 0, queries: 0, exceptions: 0, logs: 0, mail: 0, jobs: 0, tables: 0, rows: 0 },
  bytes: 0,
  createdAt: '2026-10-28T10:00:00.000Z',
  ...fields,
});
let findings = 0;
