import type { BoundedList, ComparisonStatus, RepoRef } from '@suite/contracts';

// Review design §3.7: the typed GitHub REST calls the review service (WP 14.3) makes, over AccountsApi.request.
// Frozen by WP 14.1; WP 14.2 implements it in this folder, and 14.3's tests use an in-memory implementation. Every
// method takes the account id first and the abort signal last; ids are strings (GitHub's are 64-bit numbers). A
// repository whose host isn't the account's is refused (INVALID_INPUT) before anything is sent.
//
// beyond spec §3.7: `pulls` takes no filter. GitHub's search (review requested, team requests included) returns
// issues without head commits, so the service lists the open pull requests once and filters them with the numbers
// `reviewRequested` returns; "mine" is the author's login. `installedRepositories` serves review.repositories.list.
//
// Review Phase 2 plan §3.9 (PR 2): the reads of re-testing (compare), preflight (branchRules, branch), Home
// (searchRequested) and the gate (commitPulls, checkRuns, statuses, reviews), and the rate limit each account last saw.
// They read only; the policies (which steps to re-test, the gate's states) are the review service's (PRs 3–7).

export interface RawPull {
  number: number;
  title: string;
  url: string; // the pull request's page (html_url)
  author: { login: string; association: string };
  headRef: string;
  headSha: string;
  baseRef: string;
  fork: boolean; // the head repository isn't the base repository
  draft: boolean;
  updatedAt: string;
}

/** Whether a pull request is still open, and for a merged one its merge commit (never GitHub's test merge). */
export interface RawPullState {
  state: 'open' | 'closed';
  merged: boolean;
  mergeSha: string | null;
}

export interface RawPullDetail extends RawPull, RawPullState {
  body: string; // '' when GitHub returns null
  commits: number;
  changedFiles: number;
}

/** A pull request a commit belongs to (GET /commits/{sha}/pulls). */
export interface RawCommitPull extends RawPull, RawPullState {}

/**
 * GET /compare/{from}...{to}: how `to` relates to `from`, and the files that changed (both names of a rename), at most
 * COMPARE_FILES_MAX. `unknown` when GitHub can't say: a commit it no longer has (a force-push), an answer too large to
 * read, or one that doesn't parse.
 */
export interface RawComparison {
  status: ComparisonStatus;
  aheadBy: number | null;
  files: string[];
  truncated: boolean;
}

/** A required status check, and whether it must come from a particular GitHub App. */
export interface RequiredCheck {
  context: string;
  app: boolean;
}

/**
 * The rulesets that apply to a branch, as anyone who can read the repository sees them (GET /rules/branches/{b});
 * null when none asks for a review or a check. `skippedChecks` counts required checks whose name the contract can't
 * hold (longer than a check name, several lines): something is required that the list doesn't show.
 */
export interface RawBranchRules {
  reviewsRequired: number | null;
  dismissStale: boolean;
  checks: RequiredCheck[];
  skippedChecks: number;
}

/**
 * A branch's head, and classic protection as a reader sees it (GET /branches/{b}): its required checks but not its
 * review rules. `protected` and `checks` are null when GitHub doesn't show them.
 */
export interface RawBranch {
  sha: string;
  protected: boolean | null;
  checks: RequiredCheck[] | null;
  skippedChecks: number;
}

/** A completed check run. `appClientId` and `appId` name the App that made it; the gate counts only its own (§3.7). */
export interface RawCheckRun {
  id: string;
  name: string;
  headSha: string;
  conclusion: 'success' | 'failure' | 'neutral' | 'other';
  completedAt: string;
  url: string | null;
  appId: string | null;
  appClientId: string | null;
  /** The output's summary, capped; the gate reads the base marker from it. */
  summary: string;
}

/** A commit status; `creator` is the login GitHub attributes it to. */
export interface RawStatus {
  id: string;
  context: string;
  state: 'success' | 'failure' | 'error' | 'pending';
  description: string;
  creator: string | null;
  createdAt: string;
}

/**
 * A pull request review. `association` is GitHub's `author_association` (OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR …,
 * NONE when it sends something else), `bot` whether a bot account wrote it, and `commitId` null when GitHub no longer
 * has the commit (a force-push): the gate counts only a writer's approval (security review of #303).
 */
export interface RawReview {
  id: string;
  login: string;
  association: string;
  bot: boolean;
  state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED' | 'DISMISSED';
  commitId: string | null;
  submittedAt: string;
  url: string | null;
}

/** A pull request GitHub's search found, review requested from the user, in any repository on the account's host. */
export interface RawSearchPull {
  repository: RepoRef;
  number: number;
  title: string;
  url: string;
  updatedAt: string;
}

export interface PostedItem {
  id: string;
  url: string | null; // a commit status has no page of its own
}

export interface GitHubApi {
  /**
   * GET /repos/{o}/{r}: the default branch, `permissions.push` and `permissions.admin` (null when GitHub doesn't say;
   * preflight shows an admin the recommended branch rules).
   */
  repository(
    accountId: string,
    repo: RepoRef,
    signal: AbortSignal,
  ): Promise<{ defaultBranch: string; canPush: boolean | null; admin: boolean | null }>;
  /**
   * GET /user/installations and each installation's repositories, at most REPOSITORIES_LIST_MAX (`truncated` when
   * there are more); no items for a token account.
   */
  installedRepositories(accountId: string, host: string, signal: AbortSignal): Promise<BoundedList<RepoRef>>;
  /** The 100 most recently updated open pull requests; ETag-cached per account and repository. */
  pulls(accountId: string, repo: RepoRef, signal: AbortSignal): Promise<RawPull[]>;
  /** The numbers of open pull requests whose review is requested from the user or one of their teams; ETag-cached. */
  reviewRequested(accountId: string, repo: RepoRef, signal: AbortSignal): Promise<number[]>;
  pull(accountId: string, repo: RepoRef, number: number, signal: AbortSignal): Promise<RawPullDetail>;
  /** A file's text at `ref` through the contents API, with its blob sha; null when there is none. */
  file(
    accountId: string,
    repo: RepoRef,
    path: string,
    ref: string,
    signal: AbortSignal,
  ): Promise<{ text: string; sha: string } | null>;
  createReview(
    accountId: string,
    repo: RepoRef,
    number: number,
    review: { commitId: string; event: 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT'; body: string },
    signal: AbortSignal,
  ): Promise<PostedItem>;
  /** A completed check run; check runs are the App's, so a token account can't create one. */
  createCheckRun(
    accountId: string,
    repo: RepoRef,
    run: {
      name: string;
      headSha: string;
      conclusion: 'success' | 'failure' | 'neutral';
      title: string;
      summary: string;
      detailsUrl: string | null;
    },
    signal: AbortSignal,
  ): Promise<PostedItem>;
  createStatus(
    accountId: string,
    repo: RepoRef,
    sha: string,
    status: { context: string; state: 'success' | 'failure'; description: string; targetUrl: string | null },
    signal: AbortSignal,
  ): Promise<PostedItem>;
  /** The pull request's conversation comment written by `login` that contains `marker`, or null. */
  findMarkedComment(
    accountId: string,
    repo: RepoRef,
    number: number,
    marker: string,
    login: string,
    signal: AbortSignal,
  ): Promise<{ id: string; url: string; body: string } | null>;
  /** Updates the comment with that id, or creates one when `id` is null. */
  upsertComment(
    accountId: string,
    repo: RepoRef,
    number: number,
    comment: { id: string | null; body: string },
    signal: AbortSignal,
  ): Promise<{ id: string; url: string }>;

  // Review Phase 2 plan §3.9.
  /** Never throws for a comparison GitHub can't make or the client can't read: that is status `unknown`. */
  compare(
    accountId: string,
    repo: RepoRef,
    from: string,
    to: string,
    signal: AbortSignal,
  ): Promise<RawComparison>;
  /** ETag-cached. */
  branchRules(
    accountId: string,
    repo: RepoRef,
    branch: string,
    signal: AbortSignal,
  ): Promise<RawBranchRules | null>;
  /** ETag-cached; NOT_FOUND for a branch GitHub doesn't have. */
  branch(accountId: string, repo: RepoRef, branch: string, signal: AbortSignal): Promise<RawBranch>;
  /** At most 100; ETag-cached. */
  commitPulls(accountId: string, repo: RepoRef, sha: string, signal: AbortSignal): Promise<RawCommitPull[]>;
  /** The newest completed run of `name` per App (filter=latest), at most 100; ETag-cached. */
  checkRuns(
    accountId: string,
    repo: RepoRef,
    sha: string,
    name: string,
    signal: AbortSignal,
  ): Promise<RawCheckRun[]>;
  /** Newest first, as GitHub lists them, at most 100; ETag-cached. */
  statuses(accountId: string, repo: RepoRef, sha: string, signal: AbortSignal): Promise<RawStatus[]>;
  /** Oldest first, as GitHub lists them, at most 1,000 (ten pages; `truncated` when the tenth is full); ETag-cached. */
  reviews(
    accountId: string,
    repo: RepoRef,
    number: number,
    signal: AbortSignal,
  ): Promise<BoundedList<RawReview>>;
  /** Open pull requests whose review is requested from the user, newest first, at most PULLS_TO_TEST_MAX. */
  searchRequested(accountId: string, host: string, signal: AbortSignal): Promise<RawSearchPull[]>;
  /** What the account's last answer said of its rate limit, a 304 included; null before any. */
  rateLimit(accountId: string): { remaining: number; resetAt: string } | null;
}
