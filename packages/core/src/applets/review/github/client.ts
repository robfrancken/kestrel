import {
  GitShaSchema,
  PULL_BODY_MAX,
  REPOSITORIES_LIST_MAX,
  RepoRefSchema,
  isRefName,
  isSuiteError,
  suiteError,
  type BoundedList,
  type RepoRef,
} from '@suite/contracts';

import type { AccountRequest, AccountResponse, AccountsApi } from '#core/accounts/api';
import { hostEndpoints } from '#core/accounts/hosts';
import type { GitHubApi, HostingCapabilities, PostedItem, RawPullDetail } from './api';
import {
  hostPage,
  idOf,
  int,
  list,
  malformed,
  obj,
  posted,
  pullState,
  rawPull,
  repoPath,
  requirePullNumber,
  str,
  type Json,
} from './json';
import { phase2Reads } from './reads';

// Review design §3.2 and §3.7: GitHub's REST API, typed, over the accounts service (which signs, refreshes and maps
// errors). Lists are cached per account and request with their ETags, so a refresh that finds nothing new costs no
// rate limit; the cache is bounded, and an account's entries go when the account does. What GitHub sends is read in
// json.ts.

/** The project file is read through the contents API; a larger one is refused. */
const FILE_MAX_BYTES = 1024 * 1024;
/** Pages read at most when a list is paged (100 items each). */
const MAX_PAGES = 10;
/** Answers kept for their ETags at most; the least recently used goes first. */
export const ETAG_CACHE_MAX = 100;

interface Cached {
  accountId: string;
  etag: string;
  body: unknown;
}

const enc = encodeURIComponent;

/** Review Phase 3 plan §3.3.4: everything but GitLab's external status checks and approvals pinned to a head. */
export const GITHUB_CAPABILITIES: HostingCapabilities = {
  checkRuns: true,
  appIdentity: true,
  installations: true,
  approvalPinnedToHead: false,
  externalChecks: false,
  requestChanges: true,
};

export function createGitHubApi(accounts: AccountsApi): GitHubApi {
  const cache = new Map<string, Cached>();
  /** Review Phase 2 plan §3.3: what each account's last answer said of its rate limit, for the watcher. */
  const rateLimits = new Map<string, AccountResponse['rateLimit']>();
  accounts.onRemoved((accountId) => {
    for (const [key, cached] of cache) if (cached.accountId === accountId) cache.delete(key);
    rateLimits.delete(accountId);
  });

  /**
   * An authorized request, remembering the rate limit its answer reported. A search answers with GitHub's search
   * limit (30 a minute), not the core one the watcher budgets (security review of #296), so it isn't kept.
   */
  async function request(
    accountId: string,
    req: AccountRequest,
    signal: AbortSignal,
  ): Promise<AccountResponse> {
    const response = await accounts.request(accountId, req, signal);
    if (!req.path.startsWith('/search/')) rateLimits.set(accountId, response.rateLimit);
    return response;
  }

  /** Keeps `cached` as the most recently used answer, dropping the least recently used past ETAG_CACHE_MAX. */
  function remember(key: string, cached: Cached): void {
    cache.delete(key);
    cache.set(key, cached);
    const [oldest] = cache.keys();
    if (cache.size > ETAG_CACHE_MAX && oldest !== undefined) cache.delete(oldest);
  }

  /**
   * The account must sign in to the repository's host: a token never goes to another host. A GitHub repository is an
   * owner and a name, never in a subgroup (review Phase 3 plan §3.3.4), so a nested owner is refused before any request.
   */
  function check(accountId: string, where: string | RepoRef) {
    if (typeof where !== 'string' && where.owner.includes('/'))
      throw suiteError('INVALID_INPUT', `${where.owner}/${where.name} isn't a GitHub repository`);
    const host = typeof where === 'string' ? where : where.host;
    const account = accounts.forHost('github', host);
    if (account?.id !== accountId)
      throw suiteError('INVALID_INPUT', `This account doesn't sign in to ${host}`, {
        data: { reason: 'otherHost' },
      });
    return account;
  }

  async function call(
    accountId: string,
    req: Omit<AccountRequest, 'reason'>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const response = await request(accountId, { ...req, reason: 'api' }, signal);
    return response.body;
  }

  /** A GET answered from the cache when GitHub says nothing changed (304). */
  async function cachedGet(
    accountId: string,
    path: string,
    query: Record<string, string> | undefined,
    signal: AbortSignal,
  ): Promise<unknown> {
    const key = `${accountId} ${path}?${new URLSearchParams(query).toString()}`;
    const cached = cache.get(key);
    const response = await request(
      accountId,
      { method: 'GET', path, ...(query ? { query } : {}), etag: cached?.etag ?? null, reason: 'api' },
      signal,
    );
    if (response.status === 304 && cached) {
      remember(key, cached);
      return cached.body;
    }
    if (response.etag !== null) remember(key, { accountId, etag: response.etag, body: response.body });
    return response.body;
  }

  async function installedRepositories(
    accountId: string,
    host: string,
    signal: AbortSignal,
  ): Promise<BoundedList<RepoRef>> {
    const account = check(accountId, host);
    if (account.auth !== 'app') return { items: [], truncated: false };
    const installations = list(
      obj(await cachedGet(accountId, '/user/installations', { per_page: '100' }, signal))?.['installations'],
    );
    const items: RepoRef[] = [];
    let truncated = false;
    for (const installation of installations) {
      const id = idOf(installation);
      if (id === null) continue;
      let seen = 0;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const answer = obj(
          await cachedGet(
            accountId,
            `/user/installations/${enc(id)}/repositories`,
            { per_page: '100', page: String(page) },
            signal,
          ),
        );
        const repositories = list(answer?.['repositories']);
        for (const repository of repositories) {
          const ref = {
            host,
            owner: str(obj(obj(repository)?.['owner'])?.['login']),
            name: str(obj(repository)?.['name']),
          };
          const parsed = RepoRefSchema.safeParse(ref);
          if (!parsed.success) continue;
          if (items.length === REPOSITORIES_LIST_MAX) truncated = true;
          else items.push(parsed.data);
        }
        seen += repositories.length;
        // GitHub may send fewer than asked per page: the total says when the list is done.
        if (repositories.length === 0 || seen >= (int(answer?.['total_count']) ?? 0)) break;
        if (page === MAX_PAGES) truncated = true;
      }
    }
    return { items, truncated };
  }

  /**
   * GitHub answers 404 (or 403) for a repository its App isn't installed on: say so, so the UI offers the install
   * page, when the installations don't reach the repository (§4.2).
   */
  async function orNotInstalled<T>(
    accountId: string,
    repo: RepoRef,
    signal: AbortSignal,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      const refused =
        isSuiteError(error) && (error.code === 'NOT_FOUND' || error.code === 'REMOTE_FORBIDDEN');
      if (!refused || check(accountId, repo).auth !== 'app') throw error;
      const { items, truncated } = await installedRepositories(accountId, repo.host, signal);
      const reached = items.some(
        (r) =>
          r.owner.toLowerCase() === repo.owner.toLowerCase() &&
          r.name.toLowerCase() === repo.name.toLowerCase(),
      );
      if (reached || truncated) throw error;
      throw suiteError('REMOTE_FORBIDDEN', `The GitHub App isn't installed on ${repo.owner}/${repo.name}`, {
        data: { reason: 'appNotInstalled' },
      });
    }
  }

  return {
    kind: 'github',
    capabilities: GITHUB_CAPABILITIES,
    rulesPage: (repo) =>
      `${hostEndpoints(repo.host, 'github').web}/${enc(repo.owner)}/${enc(repo.name)}/settings/rules`,
    ...phase2Reads({ check, call, cachedGet }),
    rateLimit: (accountId) => rateLimits.get(accountId) ?? null,
    // GitHub has no external status checks: a sign-off's record is the check run or the status.
    externalCheck: () => Promise.resolve(null),
    unapprove: () => Promise.reject(suiteError('UNSUPPORTED', 'GitHub withdraws an approval with a review')),
    respondExternalCheck: () =>
      Promise.reject(suiteError('UNSUPPORTED', 'GitHub has no external status checks')),

    async repository(accountId, repo, signal) {
      check(accountId, repo);
      const answer = obj(
        await orNotInstalled(accountId, repo, signal, () =>
          cachedGet(accountId, repoPath(repo), undefined, signal),
        ),
      );
      const defaultBranch = str(answer?.['default_branch']);
      if (defaultBranch === null || !isRefName(defaultBranch)) malformed('the repository');
      const permissions = obj(answer?.['permissions']);
      const flag = (value: unknown) => (typeof value === 'boolean' ? value : null);
      return { defaultBranch, canPush: flag(permissions?.['push']), admin: flag(permissions?.['admin']) };
    },

    installedRepositories,

    async pulls(accountId, repo, signal) {
      check(accountId, repo);
      const query = { state: 'open', sort: 'updated', direction: 'desc', per_page: '100' };
      const answer = await orNotInstalled(accountId, repo, signal, () =>
        cachedGet(accountId, `${repoPath(repo)}/pulls`, query, signal),
      );
      return list(answer).flatMap((item) => rawPull(item, repo.host) ?? []);
    },

    async reviewRequested(accountId, repo, signal) {
      check(accountId, repo);
      const q = `repo:${repo.owner}/${repo.name} is:pr is:open review-requested:@me`;
      const answer = obj(await cachedGet(accountId, '/search/issues', { q, per_page: '100' }, signal));
      return list(answer?.['items']).flatMap((item) => int(obj(item)?.['number']) ?? []);
    },

    async pull(accountId, repo, number, signal): Promise<RawPullDetail> {
      check(accountId, repo);
      requirePullNumber(number);
      const answer = await orNotInstalled(accountId, repo, signal, () =>
        cachedGet(accountId, `${repoPath(repo)}/pulls/${number}`, undefined, signal),
      );
      const pull = rawPull(answer, repo.host);
      if (pull === null) malformed(`pull request #${number}`);
      const detail = obj(answer)!;
      return {
        ...pull,
        ...pullState(detail),
        body: (str(detail['body']) ?? '').slice(0, PULL_BODY_MAX),
        commits: int(detail['commits']) ?? 0,
        changedFiles: int(detail['changed_files']) ?? 0,
      };
    },

    async file(accountId, repo, path, ref, signal) {
      check(accountId, repo);
      if (!isRefName(ref)) throw suiteError('INVALID_INPUT', 'Not a branch name');
      const segments = path.split('/');
      if (segments.some((segment) => segment === '' || segment === '.' || segment === '..'))
        throw suiteError('INVALID_INPUT', 'Not a path in the repository');
      let answer: Json | null;
      try {
        answer = obj(
          await call(
            accountId,
            {
              method: 'GET',
              path: `${repoPath(repo)}/contents/${segments.map(enc).join('/')}`,
              query: { ref },
            },
            signal,
          ),
        );
      } catch (error) {
        if (isSuiteError(error) && error.code === 'NOT_FOUND') return null;
        throw error;
      }
      const content = str(answer?.['content']);
      const sha = str(answer?.['sha']);
      if (answer?.['type'] !== 'file' || answer['encoding'] !== 'base64' || content === null || sha === null)
        malformed('the project file');
      const bytes = Buffer.from(content, 'base64');
      if (bytes.length > FILE_MAX_BYTES)
        throw suiteError('INVALID_INPUT', 'The project file is larger than 1 MB', {
          data: { reason: 'tooLarge' },
        });
      return { text: bytes.toString('utf8'), sha };
    },

    async createReview(accountId, repo, number, review, signal) {
      check(accountId, repo);
      const answer = await call(
        accountId,
        {
          method: 'POST',
          path: `${repoPath(repo)}/pulls/${number}/reviews`,
          body: { commit_id: review.commitId, event: review.event, body: review.body },
        },
        signal,
      );
      return posted(answer, 'the review', repo.host);
    },

    async createCheckRun(accountId, repo, run, signal) {
      check(accountId, repo);
      const answer = await call(
        accountId,
        {
          method: 'POST',
          path: `${repoPath(repo)}/check-runs`,
          body: {
            name: run.name,
            head_sha: run.headSha,
            status: 'completed',
            conclusion: run.conclusion,
            ...(run.detailsUrl === null ? {} : { details_url: run.detailsUrl }),
            output: { title: run.title, summary: run.summary },
          },
        },
        signal,
      );
      return posted(answer, 'the check run', repo.host);
    },

    async createStatus(accountId, repo, sha, status, signal): Promise<PostedItem> {
      check(accountId, repo);
      if (!GitShaSchema.safeParse(sha).success) throw suiteError('INVALID_INPUT', 'Not a commit id');
      const answer = await call(
        accountId,
        {
          method: 'POST',
          path: `${repoPath(repo)}/statuses/${sha}`,
          body: {
            state: status.state,
            context: status.context,
            description: status.description,
            ...(status.targetUrl === null ? {} : { target_url: status.targetUrl }),
          },
        },
        signal,
      );
      const id = idOf(answer);
      if (id === null) malformed('the commit status');
      return { id, url: null };
    },

    async findMarkedComment(accountId, repo, number, marker, login, signal) {
      check(accountId, repo);
      for (let page = 1; page <= MAX_PAGES; page++) {
        const comments = list(
          await call(
            accountId,
            {
              method: 'GET',
              path: `${repoPath(repo)}/issues/${number}/comments`,
              query: { per_page: '100', page: String(page) },
            },
            signal,
          ),
        );
        for (const item of comments) {
          const comment = obj(item);
          const body = str(comment?.['body']);
          const url = hostPage(comment?.['html_url'], repo.host);
          const id = idOf(comment);
          // Another tester's summary has the same marker; only the signed-in user's own one is updated (§3.5).
          if (
            body?.includes(marker) &&
            str(obj(comment?.['user'])?.['login']) === login &&
            url !== null &&
            id !== null
          )
            return { id, url, body };
        }
        if (comments.length < 100) break;
      }
      return null;
    },

    async upsertComment(accountId, repo, number, comment, signal) {
      check(accountId, repo);
      const answer =
        comment.id === null
          ? await call(
              accountId,
              {
                method: 'POST',
                path: `${repoPath(repo)}/issues/${number}/comments`,
                body: { body: comment.body },
              },
              signal,
            )
          : await call(
              accountId,
              {
                method: 'PATCH',
                path: `${repoPath(repo)}/issues/comments/${enc(comment.id)}`,
                body: { body: comment.body },
              },
              signal,
            );
      const item = posted(answer, 'the comment', repo.host);
      return { id: item.id, url: item.url ?? malformed('the comment') };
    },

    async issueAccess(accountId, repo, signal) {
      const account = check(accountId, repo);
      const answer = obj(
        await orNotInstalled(accountId, repo, signal, () =>
          cachedGet(accountId, repoPath(repo), undefined, signal),
        ),
      );
      const enabled = typeof answer?.['has_issues'] === 'boolean' ? answer['has_issues'] : null;
      if (account.auth !== 'app') return { enabled, permitted: null };
      // An App is installed once per owner: that installation's permissions say whether it may file issues.
      const installation = list(
        obj(await cachedGet(accountId, '/user/installations', { per_page: '100' }, signal))?.[
          'installations'
        ],
      )
        .map(obj)
        .find((each) => str(obj(each?.['account'])?.['login'])?.toLowerCase() === repo.owner.toLowerCase());
      if (installation === undefined) return { enabled, permitted: null };
      return { enabled, permitted: obj(installation?.['permissions'])?.['issues'] === 'write' };
    },

    async createIssue(accountId, repo, issue, signal) {
      check(accountId, repo);
      const answer = await call(
        accountId,
        { method: 'POST', path: `${repoPath(repo)}/issues`, body: { title: issue.title, body: issue.body } },
        signal,
      );
      const item = posted(answer, 'the issue', repo.host);
      return { id: item.id, url: item.url ?? malformed('the issue') };
    },
  };
}
