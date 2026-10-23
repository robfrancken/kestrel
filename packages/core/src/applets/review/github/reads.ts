import {
  CheckNameSchema,
  COMPARE_FILES_MAX,
  COMPARE_PATH_MAX,
  isSuiteError,
  LOGIN_MAX,
  PULL_TITLE_MAX,
  PULLS_TO_TEST_MAX,
  RepoRefSchema,
  suiteError,
  type Account,
} from '@suite/contracts';

import type { AccountRequest } from '#core/accounts/api';
import { hostEndpoints } from '#core/accounts/hosts';
import { cut } from '../text';
import type {
  GitHubApi,
  RawBranch,
  RawBranchRules,
  RawCheckRun,
  RawComparison,
  RawReview,
  RawSearchPull,
  RawStatus,
  RequiredCheck,
} from './api';
import {
  branchPath,
  hostPage,
  idOf,
  int,
  isSha,
  list,
  malformed,
  obj,
  pullState,
  rawPull,
  repoPath,
  str,
  type Json,
} from './json';

// Review Phase 2 plan §3.9 (PR 2): the reads of re-testing, preflight, Home and the deploy gate, over the client's
// transport (client.ts: the host check, the authorized call and the ETag cache). Each reads what GitHub sends
// defensively: a malformed item is skipped, a list is capped, and a ref, a SHA, a login or a page is checked before
// it is kept. They decide nothing: which steps to re-test and what the gate says are the review service's.

/** What the reads need of the client. */
export interface Transport {
  /** The account that signs in to `host`, or INVALID_INPUT `otherHost`: a token never goes to another host. */
  check: (accountId: string, host: string) => Account;
  call: (accountId: string, req: Omit<AccountRequest, 'reason'>, signal: AbortSignal) => Promise<unknown>;
  cachedGet: (
    accountId: string,
    path: string,
    query: Record<string, string> | undefined,
    signal: AbortSignal,
  ) => Promise<unknown>;
}

type Reads = Pick<
  GitHubApi,
  | 'compare'
  | 'branchRules'
  | 'branch'
  | 'commitPulls'
  | 'checkRuns'
  | 'statuses'
  | 'reviews'
  | 'searchRequested'
>;

/** A check run's summary is kept up to GitHub's own limit. */
const SUMMARY_MAX = 65_536;
const STATUS_DESCRIPTION_MAX = 140;
/** Pages of reviews read at most (100 each). */
const REVIEW_PAGES = 10;
const COMPARISON_STATUSES = new Set(['ahead', 'behind', 'diverged', 'identical']);
const REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED']);
const STATUS_STATES = new Set(['success', 'failure', 'error', 'pending']);

const UNKNOWN: RawComparison = { status: 'unknown', aheadBy: null, files: [], truncated: false };

function requireSha(sha: string): void {
  if (!isSha(sha)) throw suiteError('INVALID_INPUT', 'Not a commit id');
}

/** A changed path as compare names it: one line, no control characters, at most COMPARE_PATH_MAX. */
const isComparePath = (path: string | null): path is string =>
  path !== null && path.length <= COMPARE_PATH_MAX && !/\p{Cc}/u.test(path);

/** The comparison GitHub sent, or null when any part of it can't be read: the caller says `unknown` then. */
function comparison(answer: Json | null): RawComparison | null {
  const status = str(answer?.['status']);
  const aheadBy = int(answer?.['ahead_by']);
  if (status === null || !COMPARISON_STATUSES.has(status) || aheadBy === null || aheadBy < 0) return null;
  const entries = list(answer?.['files']);
  const files: string[] = [];
  for (const entry of entries) {
    const file = obj(entry);
    const names = [
      str(file?.['filename']),
      ...(file?.['previous_filename'] === undefined ? [] : [str(file['previous_filename'])]),
    ];
    if (!names.every(isComparePath)) return null;
    for (const name of names) if (!files.includes(name)) files.push(name);
  }
  return {
    status: status as RawComparison['status'],
    aheadBy,
    files: files.slice(0, COMPARE_FILES_MAX),
    truncated: entries.length >= COMPARE_FILES_MAX || files.length > COMPARE_FILES_MAX,
  };
}

/** A required check the contract can hold, or null (a name too long, several lines …). */
function requiredCheck(context: unknown, app: unknown): RequiredCheck | null {
  const name = CheckNameSchema.safeParse(context);
  return name.success && name.data === context
    ? { context: name.data, app: app !== null && app !== undefined }
    : null;
}

/** Adds the readable checks to `into` (once each), and returns how many it couldn't read. */
function addChecks(into: RequiredCheck[], items: unknown[], appKey: string): number {
  let skipped = 0;
  for (const item of items) {
    const check =
      typeof item === 'string'
        ? requiredCheck(item, null)
        : requiredCheck(obj(item)?.['context'], obj(item)?.[appKey]);
    if (check === null) skipped += 1;
    else if (!into.some((c) => c.context === check.context && c.app === check.app)) into.push(check);
  }
  return skipped;
}

function rulesOf(answer: unknown): RawBranchRules | null {
  let reviewsRequired: number | null = null;
  let dismissStale = false;
  const checks: RequiredCheck[] = [];
  let skippedChecks = 0;
  for (const item of list(answer)) {
    const rule = obj(item);
    const parameters = obj(rule?.['parameters']);
    if (rule?.['type'] === 'pull_request') {
      const count = int(parameters?.['required_approving_review_count']);
      if (count !== null && count >= 0 && count <= 10)
        reviewsRequired = Math.max(reviewsRequired ?? 0, count);
      if (parameters?.['dismiss_stale_reviews_on_push'] === true) dismissStale = true;
    } else if (rule?.['type'] === 'required_status_checks')
      skippedChecks += addChecks(checks, list(parameters?.['required_status_checks']), 'integration_id');
  }
  if (reviewsRequired === null && checks.length === 0 && skippedChecks === 0) return null;
  return { reviewsRequired, dismissStale, checks, skippedChecks };
}

function branchOf(answer: unknown): RawBranch {
  const branch = obj(answer);
  const sha = obj(branch?.['commit'])?.['sha'];
  if (!isSha(sha)) malformed('the branch');
  const isProtected = branch?.['protected'];
  const protection = obj(branch?.['protection']);
  if (typeof isProtected !== 'boolean' || protection === null)
    return {
      sha,
      protected: typeof isProtected === 'boolean' ? isProtected : null,
      checks: null,
      skippedChecks: 0,
    };
  if (!isProtected) return { sha, protected: false, checks: [], skippedChecks: 0 };
  const required = obj(protection['required_status_checks']);
  const checks: RequiredCheck[] = [];
  const skippedChecks =
    required?.['checks'] !== undefined
      ? addChecks(checks, list(required['checks']), 'app_id')
      : addChecks(checks, list(required?.['contexts']), 'app_id');
  return { sha, protected: true, checks, skippedChecks };
}

function checkRunOf(value: unknown, host: string): RawCheckRun | null {
  const run = obj(value);
  const id = idOf(run);
  const name = str(run?.['name']);
  const headSha = run?.['head_sha'];
  const completedAt = str(run?.['completed_at']);
  if (
    id === null ||
    name === null ||
    !isSha(headSha) ||
    run?.['status'] !== 'completed' ||
    completedAt === null
  )
    return null;
  const conclusion = str(run['conclusion']);
  const app = obj(run['app']);
  const clientId = str(app?.['client_id']);
  return {
    id,
    name: cut(name, 200),
    headSha,
    conclusion:
      conclusion === 'success' || conclusion === 'failure' || conclusion === 'neutral' ? conclusion : 'other',
    completedAt,
    url: hostPage(run['html_url'], host),
    appId: idOf(app),
    appClientId: clientId !== null && clientId.length <= 100 ? clientId : null,
    summary: cut(str(obj(run['output'])?.['summary']) ?? '', SUMMARY_MAX),
  };
}

function statusOf(value: unknown): RawStatus | null {
  const status = obj(value);
  const id = idOf(status);
  const context = CheckNameSchema.safeParse(status?.['context']);
  const state = str(status?.['state']);
  const createdAt = str(status?.['created_at']);
  if (id === null || !context.success || state === null || !STATUS_STATES.has(state) || createdAt === null)
    return null;
  const creator = str(obj(status?.['creator'])?.['login']);
  return {
    id,
    context: context.data,
    state: state as RawStatus['state'],
    description: cut(str(status?.['description']) ?? '', STATUS_DESCRIPTION_MAX),
    creator: creator !== null && creator.length <= LOGIN_MAX ? creator : null,
    createdAt,
  };
}

function reviewOf(value: unknown, host: string): RawReview | null {
  const review = obj(value);
  const id = idOf(review);
  const login = str(obj(review?.['user'])?.['login']);
  const state = str(review?.['state']);
  const commitId = review?.['commit_id'];
  const submittedAt = str(review?.['submitted_at']);
  if (
    id === null ||
    login === null ||
    login.length > LOGIN_MAX ||
    state === null ||
    !REVIEW_STATES.has(state) ||
    !isSha(commitId) ||
    submittedAt === null
  )
    return null;
  return {
    id,
    login,
    state: state as RawReview['state'],
    commitId,
    submittedAt,
    url: hostPage(review?.['html_url'], host),
  };
}

/** A search result whose repository is on the account's API host, or null. */
function searchPullOf(value: unknown, host: string): RawSearchPull | null {
  const item = obj(value);
  const number = int(item?.['number']);
  const title = str(item?.['title']);
  const url = hostPage(item?.['html_url'], host);
  const updatedAt = str(item?.['updated_at']);
  const repositoryUrl = str(item?.['repository_url']);
  const prefix = `${hostEndpoints(host).api}/repos/`;
  if (number === null || number < 1 || title === null || url === null || updatedAt === null) return null;
  if (repositoryUrl === null || !repositoryUrl.startsWith(prefix)) return null;
  const [owner, name, ...rest] = repositoryUrl.slice(prefix.length).split('/');
  const repository = RepoRefSchema.safeParse({ host, owner, name });
  if (rest.length > 0 || !repository.success) return null;
  return { repository: repository.data, number, title: cut(title, PULL_TITLE_MAX), url, updatedAt };
}

export function phase2Reads({ check, call, cachedGet }: Transport): Reads {
  return {
    async compare(accountId, repo, from, to, signal) {
      check(accountId, repo.host);
      requireSha(from);
      requireSha(to);
      let answer: unknown;
      try {
        // One commit per page: the files come on the first page anyway, and the answer stays small.
        answer = await call(
          accountId,
          { method: 'GET', path: `${repoPath(repo)}/compare/${from}...${to}`, query: { per_page: '1' } },
          signal,
        );
      } catch (error) {
        // A commit GitHub no longer has (404), or an answer too large to read (IO_ERROR that a retry won't fix).
        if (
          isSuiteError(error) &&
          (error.code === 'NOT_FOUND' || (error.code === 'IO_ERROR' && !error.retryable))
        )
          return UNKNOWN;
        throw error;
      }
      return comparison(obj(answer)) ?? UNKNOWN;
    },

    async branchRules(accountId, repo, branch, signal) {
      check(accountId, repo.host);
      return rulesOf(
        await cachedGet(
          accountId,
          `${repoPath(repo)}/rules/branches/${branchPath(branch)}`,
          undefined,
          signal,
        ),
      );
    },

    async branch(accountId, repo, branch, signal) {
      check(accountId, repo.host);
      return branchOf(
        await cachedGet(accountId, `${repoPath(repo)}/branches/${branchPath(branch)}`, undefined, signal),
      );
    },

    async commitPulls(accountId, repo, sha, signal) {
      check(accountId, repo.host);
      requireSha(sha);
      const answer = await cachedGet(
        accountId,
        `${repoPath(repo)}/commits/${sha}/pulls`,
        { per_page: '100' },
        signal,
      );
      return list(answer)
        .slice(0, 100)
        .flatMap((item) => {
          const pull = rawPull(item, repo.host);
          return pull === null ? [] : [{ ...pull, ...pullState(item) }];
        });
    },

    async checkRuns(accountId, repo, sha, name, signal) {
      check(accountId, repo.host);
      requireSha(sha);
      if (!CheckNameSchema.safeParse(name).success) throw suiteError('INVALID_INPUT', 'Not a check name');
      const answer = obj(
        await cachedGet(
          accountId,
          `${repoPath(repo)}/commits/${sha}/check-runs`,
          { check_name: name, filter: 'latest', per_page: '100' },
          signal,
        ),
      );
      return list(answer?.['check_runs'])
        .slice(0, 100)
        .flatMap((item) => checkRunOf(item, repo.host) ?? []);
    },

    async statuses(accountId, repo, sha, signal) {
      check(accountId, repo.host);
      requireSha(sha);
      const answer = await cachedGet(
        accountId,
        `${repoPath(repo)}/commits/${sha}/statuses`,
        { per_page: '100' },
        signal,
      );
      return list(answer)
        .slice(0, 100)
        .flatMap((item) => statusOf(item) ?? []);
    },

    async reviews(accountId, repo, number, signal) {
      check(accountId, repo.host);
      const found: RawReview[] = [];
      for (let page = 1; page <= REVIEW_PAGES; page++) {
        const items = list(
          await cachedGet(
            accountId,
            `${repoPath(repo)}/pulls/${number}/reviews`,
            { per_page: '100', page: String(page) },
            signal,
          ),
        );
        for (const item of items.slice(0, 100)) {
          const review = reviewOf(item, repo.host);
          if (review !== null) found.push(review);
        }
        if (items.length < 100) break;
      }
      return found;
    },

    async searchRequested(accountId, host, signal) {
      check(accountId, host);
      const q = 'is:pr is:open review-requested:@me archived:false';
      const answer = obj(
        await cachedGet(
          accountId,
          '/search/issues',
          { q, sort: 'updated', order: 'desc', per_page: String(PULLS_TO_TEST_MAX) },
          signal,
        ),
      );
      return list(answer?.['items'])
        .flatMap((item) => searchPullOf(item, host) ?? [])
        .slice(0, PULLS_TO_TEST_MAX);
    },
  };
}
