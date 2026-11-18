import type { Account, AccountKind, BoundedList, ComparisonStatus, RepoRef } from '@suite/contracts';

// Review design §3.7: the typed calls the review service (WP 14.3) makes to a code host, over AccountsApi.request.
// Frozen by WP 14.1; WP 14.2 implements them for GitHub (github/), and 14.3's tests use an in-memory implementation.
// Every method takes the account id first and the abort signal last; ids are strings (GitHub's are 64-bit numbers). A
// repository whose host isn't the account's is refused (INVALID_INPUT) before anything is sent.
//
// beyond spec §3.7: `pulls` takes no filter. GitHub's search (review requested, team requests included) returns
// issues without head commits, so the service lists the open pull requests once and filters them with the numbers
// `reviewRequested` returns; "mine" is the author's login. `installedRepositories` serves review.repositories.list.
//
// Review Phase 2 plan §3.9 (PR 2): the reads of re-testing (compare), preflight (branchRules, branch), Home
// (searchRequested) and the gate (commitPulls, checkRuns, statuses, reviews), and the rate limit each account last saw.
// They read only; the policies (which steps to re-test, the gate's states) are the review service's (PRs 3–7).
//
// Review Phase 3 plan §3.3.4 (PR 3): one interface for every code host (GitHub's shape, choice 8), with the host's
// kind and capabilities. The services ask for the provider of the account they use (ReviewDeps.hosting) and branch on
// its capabilities, never on its kind.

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
  /** Whether approvals go when new commits come; null when the host doesn't say (GitLab). */
  dismissStale: boolean | null;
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

/** What a code host can do, which the services branch on (Phase 3 plan §3.3.4). */
export interface HostingCapabilities {
  /** Check runs, which only an App sign-in can create: else the sign-off's record is a commit status. */
  checkRuns: boolean;
  /** Check runs name the App that made them, so the gate counts only its own. */
  appIdentity: boolean;
  /** App installations, which preflight reads for `appNotInstalled`. */
  installations: boolean;
  /** An approval is given to one head: Approve on a moved head is blocked (`headMoved`), not only warned. */
  approvalPinnedToHead: boolean;
  /** External status checks, which a sign-off answers when the project has one named like its check. */
  externalChecks: boolean;
  /** A review that requests changes; without it, Request changes is a note and a failed status. */
  requestChanges: boolean;
}

/** A commit of the range walk (review Phase 3 plan §3.4): its id and its parents', the first parent first. */
export interface RawCommit {
  sha: string;
  parents: string[];
}

/** A project's external status check (GitLab), which a sign-off answers. */
export interface ExternalCheck {
  id: string;
  name: string;
}

export interface HostingApi {
  kind: AccountKind;
  capabilities: HostingCapabilities;
  /** The page where the repository's merge rules are set: GitHub's rulesets, GitLab's merge request settings. */
  rulesPage(repo: RepoRef): string;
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
  /**
   * WP 14.14a: whether an issue can be filed in the repository: its issues turned on (`enabled`), and for a GitHub App
   * sign-in, Issues: write in the installation's permissions (`permitted`); null when the host doesn't say.
   */
  issueAccess(
    accountId: string,
    repo: RepoRef,
    signal: AbortSignal,
  ): Promise<{ enabled: boolean | null; permitted: boolean | null }>;
  /** WP 14.14a: files an issue; its page, on the account's host. */
  createIssue(
    accountId: string,
    repo: RepoRef,
    issue: { title: string; body: string },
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
  /**
   * Whether `login` may write to the repository (2.74.0, review Phase 3 plan §3.5: a writer's image is offered): false
   * for a login the host doesn't know there.
   */
  canWrite(accountId: string, repo: RepoRef, login: string, signal: AbortSignal): Promise<boolean>;
  /** Oldest first, as GitHub lists them, at most 1,000 (ten pages; `truncated` when the tenth is full); ETag-cached. */
  reviews(
    accountId: string,
    repo: RepoRef,
    number: number,
    signal: AbortSignal,
  ): Promise<BoundedList<RawReview>>;
  /** Open pull requests whose review is requested from the user, newest first, at most PULLS_TO_TEST_MAX. */
  searchRequested(accountId: string, host: string, signal: AbortSignal): Promise<RawSearchPull[]>;
  /**
   * Review Phase 3 plan §3.4: the commits reachable from `from`, newest first, `from` itself first, at most `max` (in
   * pages of 100); `truncated` when there may be more. NOT_FOUND for a commit the host doesn't have.
   */
  commits(
    accountId: string,
    repo: RepoRef,
    from: string,
    max: number,
    signal: AbortSignal,
  ): Promise<{ commits: RawCommit[]; truncated: boolean }>;
  /** What the account's last answer said of its rate limit, a 304 included; null before any. */
  rateLimit(accountId: string): { remaining: number; resetAt: string } | null;

  // Review Phase 3 plan §3.3.5: GitLab's external status checks. Null and UNSUPPORTED where `externalChecks` is false.
  /** The project's external status check named `name`, or null. */
  externalCheck(
    accountId: string,
    repo: RepoRef,
    number: number,
    name: string,
    signal: AbortSignal,
  ): Promise<ExternalCheck | null>;
  /**
   * Review Phase 3 plan §3.3.5: withdraws the user's approval of the pull request (GitLab's Request changes and
   * Withdraw); nothing when there is none. UNSUPPORTED where `requestChanges` is true: a review does it there.
   */
  unapprove(accountId: string, repo: RepoRef, number: number, signal: AbortSignal): Promise<void>;
  /** Answers the external status check on `sha` of the pull request. */
  respondExternalCheck(
    accountId: string,
    repo: RepoRef,
    number: number,
    response: { checkId: string; sha: string; status: 'passed' | 'failed' },
    signal: AbortSignal,
  ): Promise<PostedItem>;
}

/** Whether a sign-off by `account` is a check run: an App sign-in, on a host that has them. Else a commit status. */
export const signsWithCheckRuns = (
  capabilities: Pick<HostingCapabilities, 'checkRuns'>,
  account: Pick<Account, 'auth'>,
): boolean => capabilities.checkRuns && account.auth === 'app';
