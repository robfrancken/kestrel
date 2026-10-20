import type { BoundedList, RepoRef } from '@suite/contracts';

// Review design §3.7: the typed GitHub REST calls the review service (WP 14.3) makes, over AccountsApi.request.
// Frozen by WP 14.1; WP 14.2 implements it in this folder, and 14.3's tests use an in-memory implementation. Every
// method takes the account id first and the abort signal last; ids are strings (GitHub's are 64-bit numbers). A
// repository whose host isn't the account's is refused (INVALID_INPUT) before anything is sent.
//
// beyond spec §3.7: `pulls` takes no filter. GitHub's search (review requested, team requests included) returns
// issues without head commits, so the service lists the open pull requests once and filters them with the numbers
// `reviewRequested` returns; "mine" is the author's login. `installedRepositories` serves review.repositories.list.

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

export interface RawPullDetail extends RawPull {
  body: string; // '' when GitHub returns null
  commits: number;
  changedFiles: number;
}

export interface PostedItem {
  id: string;
  url: string | null; // a commit status has no page of its own
}

export interface GitHubApi {
  /** GET /repos/{o}/{r}: the default branch and `permissions.push` (null when GitHub doesn't say). */
  repository(
    accountId: string,
    repo: RepoRef,
    signal: AbortSignal,
  ): Promise<{ defaultBranch: string; canPush: boolean | null }>;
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
  // Phase 2: compare(…), branchRules(…), commitPulls(…), checkRuns(…).
}
