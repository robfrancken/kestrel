import {
  COMPARE_FILES_MAX,
  COMPARE_PATH_MAX,
  GitShaSchema,
  isRefName,
  LOGIN_MAX,
  isSuiteError,
  PULL_TITLE_MAX,
  REPOSITORIES_LIST_MAX,
  RepoRefSchema,
  URL_MAX,
  suiteError,
  type Account,
  type BoundedList,
  type RepoRef,
} from '@suite/contracts';

import type { AccountRequest, AccountResponse, AccountsApi } from '#core/accounts/api';
import { isHostPage } from '#core/accounts/hosts';
import { int, isoDate, isSha, list, malformed, obj, str, type Json } from '../github/json';
import type {
  HostingApi,
  HostingCapabilities,
  PostedItem,
  RawBranchRules,
  RawCommit,
  RawCommitPull,
  RawComparison,
  RawPull,
  RawPullDetail,
  RawPullState,
  RawReview,
  RawSearchPull,
  RawStatus,
} from '../hosting/api';
import { approvedHead, markedHead } from '../sign-offs';
import { cut } from '../text';

// Review Phase 3 plan §3.3.4–§3.3.6 (PR 4, REVIEW-22): GitLab behind the provider interface, over AccountsApi.request
// (which sends GitLab's headers and checks its paths). A project is named by its encoded path (`acme%2Fweb%2Fshop`)
// once and by its numeric id after; a merge request is a pull request numbered by its iid. GitLab has no review body,
// no check runs and no Apps (capabilities); an approval is bound to the head it names (409 when the head moved, which
// is REVIEW_STALE), and carries no commit, so a review is derived: an approver, their access level, and the head their
// own newest marked note names (§3.3.5). Every read is checked before use: a ref by isRefName and a SHA by its pattern
// before any request, and an answer's fields one by one.

export const GITLAB_CAPABILITIES: HostingCapabilities = {
  checkRuns: false,
  appIdentity: false,
  installations: false,
  approvalPinnedToHead: true,
  externalChecks: true,
  requestChanges: false,
};

/** Answers kept for their ETags, and project ids, at most; the least recently used goes first. */
const CACHE_MAX = 100;
const PROJECTS_MAX = 200;
/** The most notes read for a merge request: ten pages of 100. */
const NOTE_PAGES = 10;
/** A project file larger than this isn't read (as on GitHub). */
const FILE_MAX = 1024 * 1024;
/** Developer: the access level whose approval counts (§3.3.5). */
const DEVELOPER = 30;
/** A project's or a group's access token acts as a bot user named like this. */
const BOT_USERNAME = /^(?:project|group)_\d+_bot/;
const MAINTAINER = 40;

const enc = encodeURIComponent;
const refused = (what: string) => suiteError('INVALID_INPUT', what);

function requireSha(sha: string): void {
  if (!GitShaSchema.safeParse(sha).success) throw refused('Not a commit id');
}

function requireRef(ref: string): void {
  if (!isRefName(ref)) throw refused('Not a branch name');
}

function requireNumber(number: number): void {
  if (!Number.isInteger(number) || number < 1 || number > 1_000_000_000)
    throw refused('Not a merge request number');
}

interface Cached {
  accountId: string;
  etag: string;
  body: unknown;
}

export function createGitLabApi(accounts: AccountsApi): HostingApi {
  const cache = new Map<string, Cached>();
  const projects = new Map<string, number>();
  const rateLimits = new Map<string, AccountResponse['rateLimit']>();
  accounts.onRemoved((accountId) => {
    for (const [key, cached] of cache) if (cached.accountId === accountId) cache.delete(key);
    for (const key of projects.keys()) if (key.startsWith(`${accountId} `)) projects.delete(key);
    rateLimits.delete(accountId);
  });

  const keep = <V>(map: Map<string, V>, key: string, value: V, max: number): void => {
    map.delete(key);
    map.set(key, value);
    const [oldest] = map.keys();
    if (map.size > max && oldest !== undefined) map.delete(oldest);
  };

  /** The account must sign in to the host: a token never goes to another host. */
  function check(accountId: string, host: string): Account {
    const account = accounts.forHost('gitlab', host);
    if (account?.id !== accountId)
      throw suiteError('INVALID_INPUT', `This account doesn't sign in to ${host}`, {
        data: { reason: 'otherHost' },
      });
    return account;
  }

  async function request(
    accountId: string,
    req: AccountRequest,
    signal: AbortSignal,
  ): Promise<AccountResponse> {
    const response = await accounts.request(accountId, req, signal);
    rateLimits.set(accountId, response.rateLimit);
    return response;
  }

  const call = async (
    accountId: string,
    req: Omit<AccountRequest, 'reason'>,
    signal: AbortSignal,
  ): Promise<unknown> => (await request(accountId, { ...req, reason: 'api' }, signal)).body;

  /** A GET answered from the cache when GitLab says nothing changed (304). */
  async function get(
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
      keep(cache, key, cached, CACHE_MAX);
      return cached.body;
    }
    if (response.etag !== null)
      keep(cache, key, { accountId, etag: response.etag, body: response.body }, CACHE_MAX);
    return response.body;
  }

  /** NOT_FOUND as null, for reads where "none" is an answer. */
  async function orNone<T>(read: () => Promise<T>): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      if (isSuiteError(error) && error.code === 'NOT_FOUND') return null;
      throw error;
    }
  }

  /** The project as GitLab names it by path, read once; afterwards its id names it. */
  async function project(accountId: string, repo: RepoRef, signal: AbortSignal): Promise<Json> {
    check(accountId, repo.host);
    const answer = obj(
      await get(accountId, `/projects/${enc(`${repo.owner}/${repo.name}`)}`, undefined, signal),
    );
    const id = int(answer?.['id']);
    if (answer === null || id === null) malformed('the project', repo.host);
    keep(projects, projectKey(accountId, repo), id, PROJECTS_MAX);
    return answer;
  }

  const projectKey = (accountId: string, repo: RepoRef) =>
    `${accountId} ${repo.host}/${repo.owner.toLowerCase()}/${repo.name.toLowerCase()}`;

  /** `/projects/<id>`, reading the id first when it isn't known yet. */
  async function base(accountId: string, repo: RepoRef, signal: AbortSignal): Promise<string> {
    check(accountId, repo.host);
    const known = projects.get(projectKey(accountId, repo));
    if (known !== undefined) return `/projects/${known}`;
    return `/projects/${int((await project(accountId, repo, signal))['id'])!}`;
  }

  /** A merge request's page on the account's host, or null. */
  const page = (value: unknown, host: string): string | null => {
    const url = str(value);
    return url !== null && url.length <= URL_MAX && isHostPage(host, url, 'gitlab') ? url : null;
  };

  /** A merge request as the interface's pull request, or null when a field doesn't parse. */
  function rawPull(value: unknown, host: string): RawPull | null {
    const mr = obj(value);
    const number = int(mr?.['iid']);
    const title = str(mr?.['title']);
    const url = page(mr?.['web_url'], host);
    const login = authorOf(mr?.['author']).username;
    const headRef = str(mr?.['source_branch']);
    const headSha = mr?.['sha'];
    const baseRef = str(mr?.['target_branch']);
    const updatedAt = isoDate(mr?.['updated_at']);
    if (
      number === null ||
      title === null ||
      url === null ||
      login === null ||
      headRef === null ||
      !isRefName(headRef) ||
      !isSha(headSha) ||
      baseRef === null ||
      !isRefName(baseRef) ||
      updatedAt === null
    )
      return null;
    return {
      number,
      title: cut(title, PULL_TITLE_MAX),
      url,
      // GitLab has no author association: a writer is told by access level where it matters (reviews).
      author: { login, association: 'NONE' },
      headRef,
      headSha,
      baseRef,
      fork: int(mr?.['source_project_id']) !== int(mr?.['target_project_id']),
      draft: mr?.['draft'] === true || mr?.['work_in_progress'] === true,
      updatedAt,
    };
  }

  /**
   * Open or not, and for a merged one the commit it became on the target: the merge commit, else the squash commit;
   * a fast-forward has neither, and its head is on the target (Phase 2's producer finds it by its head).
   */
  function pullState(value: unknown): RawPullState {
    const mr = obj(value);
    const state = str(mr?.['state']);
    const merged = state === 'merged';
    const mergeSha = [mr?.['merge_commit_sha'], mr?.['squash_commit_sha']].find(isSha) ?? null;
    return { state: state === 'opened' ? 'open' : 'closed', merged, mergeSha: merged ? mergeSha : null };
  }

  const commitPull = (value: unknown, host: string): RawCommitPull | null => {
    const pull = rawPull(value, host);
    return pull === null ? null : { ...pull, ...pullState(value) };
  };

  const mrPath = async (accountId: string, repo: RepoRef, number: number, signal: AbortSignal) => {
    requireNumber(number);
    return `${await base(accountId, repo, signal)}/merge_requests/${number}`;
  };

  /** The merge request's notes, oldest first, at most NOTE_PAGES pages. */
  /**
   * The merge request's notes, newest first, at most NOTE_PAGES pages; `truncated` when there may be more, so nothing
   * concludes from a list that could miss a newer note (security review of #358).
   */
  async function notes(
    accountId: string,
    repo: RepoRef,
    number: number,
    signal: AbortSignal,
  ): Promise<{ notes: Json[]; truncated: boolean }> {
    const path = `${await mrPath(accountId, repo, number, signal)}/notes`;
    const found: Json[] = [];
    for (let at = 1; at <= NOTE_PAGES; at++) {
      const answer = list(
        await get(
          accountId,
          path,
          { sort: 'desc', order_by: 'created_at', per_page: '100', page: String(at) },
          signal,
        ),
      );
      for (const item of answer) {
        const note = obj(item);
        if (note !== null && note['system'] !== true) found.push(note);
      }
      if (answer.length < 100) return { notes: found, truncated: false };
    }
    return { notes: found, truncated: true };
  }

  /** A note's author, the login bounded as the contract holds it. */
  const authorOf = (value: unknown): { id: number | null; username: string | null } => {
    const user = obj(value);
    const username = str(user?.['username']);
    return {
      id: int(user?.['id']),
      username: username !== null && username.length <= LOGIN_MAX ? username : null,
    };
  };

  /**
   * GitLab's quick actions run from any line of a note that starts with `/` (`/merge`, `/close`): every such line is
   * escaped, so a summary or a step's note never acts (security review of #358).
   */
  const inert = (body: string): string => body.replace(/^([ \t]*)\//gm, '$1\\/');

  const noteUrl = (repo: RepoRef, number: number, id: string) =>
    `https://${repo.host}/${repo.owner}/${repo.name}/-/merge_requests/${number}#note_${id}`;

  const pullUrl = (repo: RepoRef, number: number) =>
    `https://${repo.host}/${repo.owner}/${repo.name}/-/merge_requests/${number}`;

  /** The login the account signs in as: GitLab's filters take it. */
  const me = (accountId: string, host: string): string => check(accountId, host).login;

  /** A project's path as a repository on `host`, or null. */
  function repoOf(path: unknown, host: string): RepoRef | null {
    const full = str(path);
    const at = full?.lastIndexOf('/') ?? -1;
    if (full === null || at < 1) return null;
    const parsed = RepoRefSchema.safeParse({ host, owner: full.slice(0, at), name: full.slice(at + 1) });
    return parsed.success ? parsed.data : null;
  }

  async function pullDetail(
    accountId: string,
    repo: RepoRef,
    number: number,
    signal: AbortSignal,
  ): Promise<RawPullDetail> {
    const answer = await get(accountId, await mrPath(accountId, repo, number, signal), undefined, signal);
    const pull = rawPull(answer, repo.host) ?? malformed('the merge request', repo.host);
    const mr = obj(answer);
    return {
      ...pull,
      ...pullState(answer),
      body: str(mr?.['description']) ?? '',
      // GitLab's merge request doesn't count its commits; changes_count is a string, and may be "1000+".
      commits: 0,
      changedFiles: Number.parseInt(str(mr?.['changes_count']) ?? '0', 10) || 0,
    };
  }

  return {
    kind: 'gitlab',
    capabilities: GITLAB_CAPABILITIES,
    rulesPage: (repo) => `https://${repo.host}/${repo.owner}/${repo.name}/-/settings/merge_requests`,
    rateLimit: (accountId) => rateLimits.get(accountId) ?? null,

    async repository(accountId, repo, signal) {
      const answer = await project(accountId, repo, signal);
      const defaultBranch = str(answer['default_branch']);
      if (defaultBranch === null || !isRefName(defaultBranch)) malformed('the project', repo.host);
      const permissions = obj(answer['permissions']);
      const levels = [obj(permissions?.['project_access']), obj(permissions?.['group_access'])].map(
        (access) => int(access?.['access_level']),
      );
      const level = levels.some((l) => l !== null) ? Math.max(...levels.map((l) => l ?? 0)) : null;
      return {
        defaultBranch,
        canPush: level === null ? null : level >= DEVELOPER,
        admin: level === null ? null : level >= MAINTAINER,
      };
    },

    async installedRepositories(accountId, host, signal) {
      check(accountId, host);
      const answer = list(
        await get(
          accountId,
          '/projects',
          { membership: 'true', min_access_level: '20', simple: 'true', per_page: '100' },
          signal,
        ),
      );
      const items = answer.flatMap((item) => repoOf(obj(item)?.['path_with_namespace'], host) ?? []);
      return {
        items: items.slice(0, REPOSITORIES_LIST_MAX),
        truncated: answer.length === 100 || items.length > REPOSITORIES_LIST_MAX,
      } satisfies BoundedList<RepoRef>;
    },

    async pulls(accountId, repo, signal) {
      const path = `${await base(accountId, repo, signal)}/merge_requests`;
      const answer = await get(
        accountId,
        path,
        { state: 'opened', order_by: 'updated_at', sort: 'desc', per_page: '100' },
        signal,
      );
      return list(answer).flatMap((item) => rawPull(item, repo.host) ?? []);
    },

    async reviewRequested(accountId, repo, signal) {
      const path = `${await base(accountId, repo, signal)}/merge_requests`;
      const query = { state: 'opened', reviewer_username: me(accountId, repo.host), per_page: '100' };
      return list(await get(accountId, path, query, signal)).flatMap((item) => int(obj(item)?.['iid']) ?? []);
    },

    pull: pullDetail,

    async file(accountId, repo, path, ref, signal) {
      requireRef(ref);
      if (path === '' || path.split('/').some((part) => part === '' || part === '.' || part === '..'))
        throw refused('Not a path in the repository');
      const files = `${await base(accountId, repo, signal)}/repository/files/${enc(path)}`;
      const answer = obj(await orNone(() => get(accountId, files, { ref }, signal)));
      if (answer === null) return null;
      const content = str(answer['content']);
      const blob = str(answer['blob_id']);
      if (content === null || blob === null || answer['encoding'] !== 'base64')
        malformed('the project file', repo.host);
      const text = Buffer.from(content, 'base64');
      if (text.byteLength > FILE_MAX)
        throw suiteError('INVALID_INPUT', 'The project file is larger than 1 MB', {
          data: { reason: 'tooLarge' },
        });
      return { text: text.toString('utf8'), sha: blob };
    },

    async createReview(accountId, repo, number, review, signal) {
      // GitLab has no review: Approve is an approval bound to the tested head; the rest is the note (submit.ts).
      if (review.event !== 'APPROVE') throw suiteError('UNSUPPORTED', 'GitLab has no review but an approval');
      requireSha(review.commitId);
      const at = await mrPath(accountId, repo, number, signal);
      // GitLab answers a second approve with a 401, which reads as a revoked sign-in (security review of #358): an
      // approval that already stands is done, and one the user may not give is refused, both before any write.
      const state = obj(await get(accountId, `${at}/approvals`, undefined, signal));
      if (state?.['user_has_approved'] === true)
        return { id: `approval-${number}`, url: pullUrl(repo, number) };
      if (state?.['user_can_approve'] === false)
        throw suiteError('REMOTE_FORBIDDEN', `${repo.host} doesn't let this account approve !${number}`, {
          data: { reason: 'permission' },
        });
      const path = `${at}/approve`;
      try {
        await call(accountId, { method: 'POST', path, body: { sha: review.commitId } }, signal);
      } catch (error) {
        // 409: the head moved since the session tested it, and GitLab binds the approval to the head.
        if (!isSuiteError(error) || (error.data as { reason?: unknown } | undefined)?.reason !== 'conflict')
          throw error;
        const head = (await pullDetail(accountId, repo, number, signal)).headSha;
        throw suiteError('REVIEW_STALE', 'New commits since the tested one', {
          data: { testedSha: review.commitId, headSha: head },
        });
      }
      return { id: `approval-${number}`, url: pullUrl(repo, number) };
    },

    async unapprove(accountId, repo, number, signal) {
      const path = `${await mrPath(accountId, repo, number, signal)}/unapprove`;
      // Not approved by this user (404): there is nothing to withdraw.
      await orNone(() => call(accountId, { method: 'POST', path }, signal));
    },

    createCheckRun: () => Promise.reject(suiteError('UNSUPPORTED', 'GitLab has no check runs')),

    async createStatus(accountId, repo, sha, status, signal) {
      requireSha(sha);
      const answer = obj(
        await call(
          accountId,
          {
            method: 'POST',
            path: `${await base(accountId, repo, signal)}/statuses/${sha}`,
            body: {
              state: status.state === 'failure' ? 'failed' : 'success',
              name: status.context,
              description: status.description,
              ...(status.targetUrl === null ? {} : { target_url: status.targetUrl }),
            },
          },
          signal,
        ),
      );
      const id = int(answer?.['id']);
      if (id === null) malformed('the commit status', repo.host);
      return { id: String(id), url: null };
    },

    async findMarkedComment(accountId, repo, number, marker, login, signal) {
      // Newest first: the tester's newest marked note.
      const note = (await notes(accountId, repo, number, signal)).notes.find(
        (found) =>
          authorOf(found['author']).username?.toLowerCase() === login.toLowerCase() &&
          (str(found['body']) ?? '').includes(marker),
      );
      const id = int(note?.['id']);
      if (note === undefined || id === null) return null;
      return { id: String(id), url: noteUrl(repo, number, String(id)), body: str(note['body']) ?? '' };
    },

    async upsertComment(accountId, repo, number, comment, signal) {
      const path = `${await mrPath(accountId, repo, number, signal)}/notes`;
      const answer = obj(
        comment.id === null
          ? await call(accountId, { method: 'POST', path, body: { body: inert(comment.body) } }, signal)
          : await call(
              accountId,
              { method: 'PUT', path: `${path}/${enc(comment.id)}`, body: { body: inert(comment.body) } },
              signal,
            ),
      );
      const id = int(answer?.['id']);
      if (id === null) malformed('the note', repo.host);
      return { id: String(id), url: noteUrl(repo, number, String(id)) };
    },

    // A token's scopes say nothing of issues; a project says whether it takes them (`issues_access_level` since 12.9).
    async issueAccess(accountId, repo, signal) {
      const answer = await project(accountId, repo, signal);
      const level = str(answer['issues_access_level']);
      const enabled =
        level === 'disabled'
          ? false
          : typeof answer['issues_enabled'] === 'boolean'
            ? answer['issues_enabled']
            : null;
      return { enabled, permitted: null };
    },

    async createIssue(accountId, repo, issue, signal) {
      const path = `${await base(accountId, repo, signal)}/issues`;
      const answer = obj(
        await call(
          accountId,
          { method: 'POST', path, body: { title: issue.title, description: inert(issue.body) } },
          signal,
        ),
      );
      const iid = int(answer?.['iid']);
      const url = page(answer?.['web_url'], repo.host);
      if (iid === null || url === null) malformed('the issue', repo.host);
      return { id: String(iid), url };
    },

    async compare(accountId, repo, from, to, signal): Promise<RawComparison> {
      requireSha(from);
      requireSha(to);
      const unknown: RawComparison = { status: 'unknown', aheadBy: null, files: [], truncated: false };
      const project = await base(accountId, repo, signal);
      const diff = obj(
        await orNone(() => get(accountId, `${project}/repository/compare`, { from, to }, signal)),
      );
      if (diff === null) return unknown;
      // The ancestry, which GitLab's compare answers without.
      const mergeBase = obj(
        await orNone(() =>
          call(
            accountId,
            { method: 'GET', path: `${project}/repository/merge_base`, query: { 'refs[]': [from, to] } },
            signal,
          ),
        ),
      );
      const baseSha = mergeBase?.['id'];
      const names = list(diff['diffs']).flatMap((item) => {
        const file = obj(item);
        return [str(file?.['old_path']), str(file?.['new_path'])].filter(
          (name): name is string => name !== null && name.length <= COMPARE_PATH_MAX,
        );
      });
      const files = [...new Set(names)];
      const commits = list(diff['commits']).length;
      const status =
        from === to
          ? 'identical'
          : !isSha(baseSha)
            ? 'unknown'
            : baseSha === from
              ? 'ahead'
              : baseSha === to
                ? 'behind'
                : 'diverged';
      return {
        status,
        aheadBy: status === 'ahead' && commits > 0 ? commits : null,
        files: files.slice(0, COMPARE_FILES_MAX),
        truncated: files.length > COMPARE_FILES_MAX,
      };
    },

    async branchRules(accountId, repo, branch, signal): Promise<RawBranchRules | null> {
      requireRef(branch);
      const project = await base(accountId, repo, signal);
      const approvals = obj(await get(accountId, `${project}/approvals`, undefined, signal));
      const checks = list(
        await orNone(() => get(accountId, `${project}/external_status_checks`, undefined, signal)),
      );
      const names = checks.flatMap((item) => str(obj(item)?.['name']) ?? []);
      return {
        reviewsRequired: int(approvals?.['approvals_before_merge']),
        // GitLab keeps approvals after new commits unless the project resets them (preflight's approvalsKept).
        // Null when GitLab doesn't say (an older version, a tier without the setting): preflight then warns.
        dismissStale:
          typeof approvals?.['reset_approvals_on_push'] === 'boolean'
            ? approvals['reset_approvals_on_push']
            : null,
        checks: names.map((context) => ({ context, app: false })),
        skippedChecks: 0,
      };
    },

    async branch(accountId, repo, branch, signal) {
      requireRef(branch);
      const answer = obj(
        await get(
          accountId,
          `${await base(accountId, repo, signal)}/repository/branches/${enc(branch)}`,
          undefined,
          signal,
        ),
      );
      const sha = obj(answer?.['commit'])?.['id'];
      if (!isSha(sha)) malformed('the branch', repo.host);
      const protectedBranch = answer?.['protected'];
      return {
        sha,
        protected: typeof protectedBranch === 'boolean' ? protectedBranch : null,
        checks: null,
        skippedChecks: 0,
      };
    },

    async commitPulls(accountId, repo, sha, signal) {
      requireSha(sha);
      const path = `${await base(accountId, repo, signal)}/repository/commits/${sha}/merge_requests`;
      return list(await get(accountId, path, undefined, signal))
        .slice(0, 100)
        .flatMap((item) => commitPull(item, repo.host) ?? []);
    },

    // Review Phase 3 plan §3.4: the range walk. As on GitHub, a commit that doesn't parse fails the whole list.
    async commits(accountId, repo, from, max, signal) {
      requireSha(from);
      const path = `${await base(accountId, repo, signal)}/repository/commits`;
      const found: RawCommit[] = [];
      for (let at = 1; found.length < max; at++) {
        const answer = await get(
          accountId,
          path,
          { ref_name: from, per_page: '100', page: String(at) },
          signal,
        );
        if (!Array.isArray(answer)) malformed('the commits', repo.host);
        for (const item of answer) {
          const commit = obj(item);
          const id = commit?.['id'];
          const parents = commit?.['parent_ids'];
          if (!isSha(id) || !Array.isArray(parents) || !parents.every(isSha))
            malformed('the commits', repo.host);
          found.push({ sha: id, parents });
        }
        if (answer.length < 100) return { commits: found.slice(0, max), truncated: false };
      }
      return { commits: found.slice(0, max), truncated: true };
    },

    // GitLab has no check runs: the record is a commit status (§3.3.5).
    checkRuns: () => Promise.resolve([]),

    async statuses(accountId, repo, sha, signal) {
      requireSha(sha);
      const path = `${await base(accountId, repo, signal)}/repository/commits/${sha}/statuses`;
      const items = list(await get(accountId, path, { per_page: '100' }, signal)).flatMap(
        (item): RawStatus[] => {
          const status = obj(item);
          const id = int(status?.['id']);
          const context = str(status?.['name']);
          const state = str(status?.['status']);
          const createdAt = isoDate(status?.['created_at']);
          if (id === null || context === null || state === null || createdAt === null) return [];
          return [
            {
              id: String(id),
              context,
              state:
                state === 'success'
                  ? 'success'
                  : state === 'failed'
                    ? 'failure'
                    : state === 'canceled'
                      ? 'error'
                      : 'pending',
              description: str(status?.['description']) ?? '',
              creator: authorOf(status?.['author']).username,
              createdAt,
            },
          ];
        },
      );
      // Newest first, as GitHub lists them (sign-offs.ts reads it that way).
      return items.sort(
        (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || Number(b.id) - Number(a.id),
      );
    },

    // 2.74.0 (review Phase 3 plan §3.5): a Developer or above, as `members/all` counts inherited access too.
    async canWrite(accountId, repo, login, signal) {
      if (!/^[A-Za-z0-9_.-]{1,255}$/.test(login)) return false;
      const project = await base(accountId, repo, signal);
      const users = list(await get(accountId, '/users', { username: login }, signal));
      const userId = int(obj(users[0])?.['id']);
      if (userId === null) return false;
      const member = obj(
        await orNone(() => get(accountId, `${project}/members/all/${userId}`, undefined, signal)),
      );
      return (int(member?.['access_level']) ?? 0) >= DEVELOPER;
    },

    async reviews(accountId, repo, number, signal) {
      const path = await mrPath(accountId, repo, number, signal);
      const project = await base(accountId, repo, signal);
      const approvers = list(
        obj(await get(accountId, `${path}/approvals`, undefined, signal))?.['approved_by'],
      )
        .map((item) => authorOf(obj(item)?.['user']))
        .filter(
          (user): user is { id: number; username: string } => user.id !== null && user.username !== null,
        );
      const read =
        approvers.length > 0 ? await notes(accountId, repo, number, signal) : { notes: [], truncated: false };
      const items: RawReview[] = [];
      for (const { id: userId, username: login } of approvers.slice(0, 100)) {
        const member = obj(
          await orNone(() => get(accountId, `${project}/members/all/${userId}`, undefined, signal)),
        );
        const level = int(member?.['access_level']) ?? 0;
        // GitLab names a bot in neither approvals nor members: its own record does, and its username's shape.
        const user = obj(await orNone(() => get(accountId, `/users/${userId}`, undefined, signal)));
        const bot = user?.['bot'] === true || BOT_USERNAME.test(login);
        // Their newest sign-off note (it carries the check's marker) names the head they approved, if any: Comment
        // only carries it forward, Request changes drops it (security review of #358).
        const signedOff = read.notes.find(
          (note) => authorOf(note['author']).id === userId && markedHead(str(note['body']) ?? '') !== null,
        );
        const noteId = int(signedOff?.['id']);
        items.push({
          id: `approval-${userId}`,
          login,
          association: level >= DEVELOPER ? 'MEMBER' : 'NONE',
          bot,
          state: 'APPROVED',
          commitId: signedOff === undefined ? null : approvedHead(str(signedOff['body']) ?? ''),
          submittedAt: isoDate(signedOff?.['created_at']) ?? new Date(0).toISOString(),
          url: noteId === null ? pullUrl(repo, number) : noteUrl(repo, number, String(noteId)),
        });
      }
      // Notes past what is read could hold a newer sign-off: nothing is concluded then.
      return { items, truncated: approvers.length > 100 || read.truncated };
    },

    async searchRequested(accountId, host, signal) {
      const query = { scope: 'all', state: 'opened', reviewer_username: me(accountId, host), per_page: '20' };
      return list(await get(accountId, '/merge_requests', query, signal)).flatMap((item): RawSearchPull[] => {
        const mr = obj(item);
        const full = str(obj(mr?.['references'])?.['full']);
        const at = full?.lastIndexOf('!') ?? -1;
        const repository = full === null || at < 0 ? null : repoOf(full.slice(0, at), host);
        const pull = rawPull(item, host);
        return repository === null || pull === null
          ? []
          : [
              {
                repository,
                number: pull.number,
                title: pull.title,
                url: pull.url,
                updatedAt: pull.updatedAt,
              },
            ];
      });
    },

    async externalCheck(accountId, repo, number, name, signal) {
      requireNumber(number);
      const path = `${await base(accountId, repo, signal)}/external_status_checks`;
      // Not on this project or this GitLab tier: none.
      const checks = list(await orNone(() => get(accountId, path, undefined, signal)));
      for (const item of checks) {
        const check = obj(item);
        const id = int(check?.['id']);
        if (id !== null && str(check?.['name']) === name) return { id: String(id), name };
      }
      return null;
    },

    async respondExternalCheck(accountId, repo, number, response, signal): Promise<PostedItem> {
      requireSha(response.sha);
      const checkId = Number(response.checkId);
      if (!Number.isInteger(checkId) || checkId < 1) throw refused('Not an external status check');
      const path = `${await mrPath(accountId, repo, number, signal)}/status_check_responses`;
      const answer = obj(
        await call(
          accountId,
          {
            method: 'POST',
            path,
            body: { sha: response.sha, external_status_check_id: checkId, status: response.status },
          },
          signal,
        ),
      );
      const id = int(answer?.['id']);
      if (id === null) malformed('the status check response', repo.host);
      return { id: String(id), url: pullUrl(repo, number) };
    },
  };
}
