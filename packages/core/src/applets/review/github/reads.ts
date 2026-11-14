import {
  CheckNameSchema,
  COMPARE_FILES_MAX,
  COMPARE_PATH_MAX,
  isSuiteError,
  LOGIN_MAX,
  PREFLIGHT_CHECKS_MAX,
  PULL_TITLE_MAX,
  PULLS_TO_TEST_MAX,
  RepoRefSchema,
  suiteError,
  type Account,
  type RepoRef,
} from '@suite/contracts';

import type { AccountRequest } from '#core/accounts/api';
import { hostEndpoints } from '#core/accounts/hosts';
import { cut } from '../text';
import type {
  GitHubApi,
  RawBranch,
  RawBranchRules,
  RawCheckRun,
  RawCommit,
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
  isoDate,
  isSha,
  list,
  malformed,
  obj,
  pullState,
  rawPull,
  repoPath,
  requirePullNumber,
  str,
  type Json,
} from './json';

// Review Phase 2 plan §3.9 (PR 2): the reads of re-testing, preflight, Home and the deploy gate, over the client's
// transport (client.ts: the host check, the authorized call and the ETag cache). Each reads what GitHub sends
// defensively: a malformed item is skipped, a list is capped, and a ref, a SHA, a login or a page is checked before
// it is kept. They decide nothing: which steps to re-test and what the gate says are the review service's.

/** What the reads need of the client. */
export interface Transport {
  /**
   * The account that signs in to the host (or the repository's), or INVALID_INPUT `otherHost`: a token never goes to
   * another host. A repository with a nested owner is INVALID_INPUT too: GitHub has no subgroups.
   */
  check: (accountId: string, where: string | RepoRef) => Account;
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
  | 'commits'
  | 'compare'
  | 'branchRules'
  | 'branch'
  | 'commitPulls'
  | 'checkRuns'
  | 'statuses'
  | 'canWrite'
  | 'reviews'
  | 'searchRequested'
>;

/** A check run's summary is kept up to GitHub's own limit. */
const SUMMARY_MAX = 65_536;
const STATUS_DESCRIPTION_MAX = 140;
/** The permissions that write to a repository, as GitHub's collaborator permission names them. */
const WRITE_PERMISSIONS = new Set(['admin', 'maintain', 'write']);
/** A GitHub login, or an App's bot (`name[bot]`): nothing else goes in the path. */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;
/** Pages of reviews read at most (100 each). */
const REVIEW_PAGES = 10;
const COMPARISON_STATUSES = new Set(['ahead', 'behind', 'diverged', 'identical']);
const REVIEW_STATES = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED']);
/** GitHub's `author_association` values; anything else reads as NONE. */
const ASSOCIATIONS = new Set([
  'OWNER',
  'MEMBER',
  'COLLABORATOR',
  'CONTRIBUTOR',
  'FIRST_TIME_CONTRIBUTOR',
  'FIRST_TIMER',
  'MANNEQUIN',
  'NONE',
]);
const STATUS_STATES = new Set(['success', 'failure', 'error', 'pending']);

/** A GitHub App's client ID, as brand.json's `github.appClientId` allows it. */
const CLIENT_ID = /^[A-Za-z0-9._-]{1,100}$/;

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
  const entries = answer?.['files'];
  // No list of files, or new commits with none listed, tells nothing about what changed (security review of #301).
  if (!Array.isArray(entries) || (aheadBy > 0 && entries.length === 0)) return null;
  // One past the cap is enough to know the list is truncated; a huge answer is never walked (security review of #296).
  const files = new Set<string>();
  for (const entry of entries.slice(0, COMPARE_FILES_MAX + 1)) {
    const file = obj(entry);
    const names = [
      str(file?.['filename']),
      ...(file?.['previous_filename'] === undefined ? [] : [str(file['previous_filename'])]),
    ];
    if (!names.every(isComparePath)) return null;
    for (const name of names) files.add(name);
  }
  return {
    status: status as RawComparison['status'],
    aheadBy,
    files: [...files].slice(0, COMPARE_FILES_MAX),
    truncated: entries.length >= COMPARE_FILES_MAX || files.size > COMPARE_FILES_MAX,
  };
}

/** A required check the contract can hold, or null (a name too long, several lines …). */
function requiredCheck(context: unknown, app: unknown): RequiredCheck | null {
  const name = CheckNameSchema.safeParse(context);
  return name.success && name.data === context
    ? { context: name.data, app: app !== null && app !== undefined }
    : null;
}

/** Required checks as they are read: at most PREFLIGHT_CHECKS_MAX kept, each once, and how many were skipped. */
interface CheckList {
  checks: RequiredCheck[];
  keys: Set<string>;
  skipped: number;
  /** Items looked at so far, across the answer's rules. */
  read: number;
}

/** Of a whole answer, at most this many required checks are looked at; the rest count as skipped. */
const CHECKS_READ_MAX = 2 * PREFLIGHT_CHECKS_MAX;

const checkList = (): CheckList => ({ checks: [], keys: new Set(), skipped: 0, read: 0 });

/**
 * Adds the readable checks of `items` to `into`. Past CHECKS_READ_MAX items in all, or PREFLIGHT_CHECKS_MAX kept, the
 * rest only count as skipped, so a huge answer costs no time (security review of #296).
 */
function addChecks(into: CheckList, items: unknown[], appKey: string): void {
  const room = Math.max(CHECKS_READ_MAX - into.read, 0);
  const looked = items.slice(0, room);
  into.read += looked.length;
  into.skipped += items.length - looked.length;
  for (const item of looked) {
    const check =
      typeof item === 'string'
        ? requiredCheck(item, null)
        : requiredCheck(obj(item)?.['context'], obj(item)?.[appKey]);
    if (check === null || into.checks.length >= PREFLIGHT_CHECKS_MAX) {
      into.skipped += 1;
      continue;
    }
    const key = `${check.app ? 'app' : 'any'}:${check.context}`;
    if (!into.keys.has(key)) {
      into.keys.add(key);
      into.checks.push(check);
    }
  }
}

function rulesOf(answer: unknown): RawBranchRules | null {
  let reviewsRequired: number | null = null;
  let dismissStale = false;
  const found = checkList();
  for (const item of list(answer)) {
    const rule = obj(item);
    const parameters = obj(rule?.['parameters']);
    if (rule?.['type'] === 'pull_request') {
      const count = int(parameters?.['required_approving_review_count']);
      if (count !== null && count >= 0 && count <= 10)
        reviewsRequired = Math.max(reviewsRequired ?? 0, count);
      if (parameters?.['dismiss_stale_reviews_on_push'] === true) dismissStale = true;
    } else if (rule?.['type'] === 'required_status_checks')
      addChecks(found, list(parameters?.['required_status_checks']), 'integration_id');
  }
  if (reviewsRequired === null && found.checks.length === 0 && found.skipped === 0) return null;
  return { reviewsRequired, dismissStale, checks: found.checks, skippedChecks: found.skipped };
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
  const found = checkList();
  addChecks(found, list(required?.['checks'] ?? required?.['contexts']), 'app_id');
  return { sha, protected: true, checks: found.checks, skippedChecks: found.skipped };
}

function checkRunOf(value: unknown, host: string): RawCheckRun | null {
  const run = obj(value);
  const id = idOf(run);
  const name = str(run?.['name']);
  const headSha = run?.['head_sha'];
  const completedAt = isoDate(run?.['completed_at']);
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
    appClientId: clientId !== null && CLIENT_ID.test(clientId) ? clientId : null,
    summary: cut(str(obj(run['output'])?.['summary']) ?? '', SUMMARY_MAX),
  };
}

function statusOf(value: unknown): RawStatus | null {
  const status = obj(value);
  const id = idOf(status);
  // Matched exactly, as required checks are: the name schema trims, and the gate matches by name.
  const context = CheckNameSchema.safeParse(status?.['context']);
  const state = str(status?.['state']);
  const createdAt = isoDate(status?.['created_at']);
  if (
    id === null ||
    !context.success ||
    context.data !== status?.['context'] ||
    state === null ||
    !STATUS_STATES.has(state) ||
    createdAt === null
  )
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

/**
 * A review, or null. One whose commit GitHub no longer has (`commit_id` null after a force-push) is kept with a null
 * commit: it is still the reviewer's latest decision (security review of #303).
 */
function reviewOf(value: unknown, host: string): RawReview | null {
  const review = obj(value);
  const id = idOf(review);
  const user = obj(review?.['user']);
  const login = str(user?.['login']);
  const state = str(review?.['state']);
  const commitId = review?.['commit_id'];
  const association = str(review?.['author_association']);
  const submittedAt = isoDate(review?.['submitted_at']);
  if (
    id === null ||
    login === null ||
    login.length > LOGIN_MAX ||
    state === null ||
    !REVIEW_STATES.has(state) ||
    submittedAt === null
  )
    return null;
  return {
    id,
    login,
    association: association !== null && ASSOCIATIONS.has(association) ? association : 'NONE',
    bot: user?.['type'] === 'Bot',
    state: state as RawReview['state'],
    commitId: isSha(commitId) ? commitId : null,
    submittedAt,
    url: hostPage(review?.['html_url'], host),
  };
}

/** A commit of the list (GET /commits): its id and its parents' ids, the first parent first; null otherwise. */
function rawCommit(value: unknown): RawCommit | null {
  const item = obj(value);
  const sha = item?.['sha'];
  const parents = item?.['parents'];
  if (!isSha(sha) || !Array.isArray(parents)) return null;
  const ids = parents.map((parent) => obj(parent)?.['sha']);
  return ids.every(isSha) ? { sha, parents: ids } : null;
}

/** A search result whose repository is on the account's API host, or null. */
function searchPullOf(value: unknown, host: string): RawSearchPull | null {
  const item = obj(value);
  const number = int(item?.['number']);
  const title = str(item?.['title']);
  const url = hostPage(item?.['html_url'], host);
  const updatedAt = isoDate(item?.['updated_at']);
  const repositoryUrl = str(item?.['repository_url']);
  const prefix = `${hostEndpoints(host, 'github').api}/repos/`;
  if (number === null || number < 1 || title === null || url === null || updatedAt === null) return null;
  if (repositoryUrl === null || !repositoryUrl.startsWith(prefix)) return null;
  const [owner, name, ...rest] = repositoryUrl.slice(prefix.length).split('/');
  const repository = RepoRefSchema.safeParse({ host, owner, name });
  if (rest.length > 0 || !repository.success) return null;
  return { repository: repository.data, number, title: cut(title, PULL_TITLE_MAX), url, updatedAt };
}

/** The commit list's page size. */
const COMMITS_PAGE = 100;

export function phase2Reads({ check, call, cachedGet }: Transport): Reads {
  return {
    // Review Phase 3 plan §3.4: the range walk's list, in pages of 100. Unlike the lists above, a commit that doesn't
    // parse fails the whole list: a walk past a gap could reach the wrong commit, so the gate says unknown instead.
    async commits(accountId, repo, from, max, signal) {
      check(accountId, repo);
      requireSha(from);
      const commits: RawCommit[] = [];
      for (let page = 1; commits.length < max; page++) {
        const answer = await cachedGet(
          accountId,
          `${repoPath(repo)}/commits`,
          { sha: from, per_page: String(COMMITS_PAGE), page: String(page) },
          signal,
        );
        if (!Array.isArray(answer)) malformed('the commits');
        for (const item of answer) commits.push(rawCommit(item) ?? malformed('the commits'));
        if (answer.length < COMMITS_PAGE) return { commits: commits.slice(0, max), truncated: false };
      }
      return { commits: commits.slice(0, max), truncated: true };
    },

    async compare(accountId, repo, from, to, signal) {
      check(accountId, repo);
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
      check(accountId, repo);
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
      check(accountId, repo);
      return branchOf(
        await cachedGet(accountId, `${repoPath(repo)}/branches/${branchPath(branch)}`, undefined, signal),
      );
    },

    async commitPulls(accountId, repo, sha, signal) {
      check(accountId, repo);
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
      check(accountId, repo);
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

    async canWrite(accountId, repo, login, signal) {
      check(accountId, repo);
      if (!GITHUB_LOGIN.test(login)) return false;
      try {
        const path = `${repoPath(repo)}/collaborators/${encodeURIComponent(login)}/permission`;
        const answer = obj(await call(accountId, { method: 'GET', path }, signal));
        return WRITE_PERMISSIONS.has(str(answer?.['permission']) ?? '');
      } catch (error) {
        if (isSuiteError(error) && error.code === 'NOT_FOUND') return false;
        throw error;
      }
    },

    async statuses(accountId, repo, sha, signal) {
      check(accountId, repo);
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
      check(accountId, repo);
      requirePullNumber(number);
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
        if (items.length < 100) return { items: found, truncated: false };
      }
      // A full tenth page: there may be more, so the list isn't the reviewers' last word.
      return { items: found, truncated: true };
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
