import {
  PULL_BODY_MAX,
  PULL_TITLE_MAX,
  PULLS_LIST_MAX,
  SESSIONS_LIST_MAX,
  type PullDetail,
  type PullFilter,
  type PullSummary,
  type RepoRef,
} from '@suite/contracts';

import { requireAccount, sameLogin, type ReviewDeps } from './deps';
import type { RawPull } from './github/api';
import type { Sessions } from './sessions';

// Review design §2.1 item 4: the 100 most recently updated open pull requests (the GitHub client answers a refresh
// that finds nothing new from its ETag cache), filtered here: GitHub's search names the ones whose review is requested
// from the user or one of their teams, and "mine" is the author's login. A refresh also notes which tested pull
// requests have closed, and prunes their sessions 90 days later (§3.3).

/** Sessions of a pull request that closed this long ago are removed. */
const PRUNE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;

export interface Pulls {
  list(repository: RepoRef, filter: PullFilter, signal: AbortSignal): Promise<PullSummary[]>;
  get(repository: RepoRef, number: number, signal: AbortSignal): Promise<PullDetail>;
}

/** At most `max` UTF-16 units, never splitting a surrogate pair. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  const end = /[\uD800-\uDBFF]/.test(text[max - 1] ?? '') ? max - 1 : max;
  return text.slice(0, end);
}

export function createPulls(deps: ReviewDeps, sessions: Pick<Sessions, 'lastSession'>): Pulls {
  const summary = (
    repository: RepoRef,
    pull: RawPull,
    login: string,
    requested: ReadonlySet<number>,
  ): PullSummary => ({
    repository,
    number: pull.number,
    title: cut(pull.title, PULL_TITLE_MAX),
    url: pull.url,
    author: { ...pull.author },
    headRef: pull.headRef,
    headSha: pull.headSha,
    baseRef: pull.baseRef,
    fork: pull.fork,
    draft: pull.draft,
    updatedAt: pull.updatedAt,
    reviewRequestedFromMe: requested.has(pull.number),
    mine: sameLogin(pull.author.login, login),
    lastSession: sessions.lastSession(repository, pull.number),
  });

  /**
   * Notes when each session's pull request was first seen closed (only from a complete list: one of 100 can't tell a
   * closed pull request from an older one), and prunes the sessions of those closed long ago.
   */
  function trackClosed(repository: RepoRef, open: ReadonlySet<number>, complete: boolean): void {
    const { store } = deps;
    const now = deps.now();
    for (const row of store.reviewSessions.list({ repository }, SESSIONS_LIST_MAX)) {
      const isOpen = open.has(row.number);
      if (isOpen && row.closedAt !== null)
        store.reviewSessions.update(row.id, { closedAt: null, updatedAt: row.updatedAt });
      else if (!isOpen && complete && row.closedAt === null)
        store.reviewSessions.update(row.id, { closedAt: now.toISOString(), updatedAt: row.updatedAt });
    }
    const pruned = store.reviewSessions.pruneClosed(new Date(now.getTime() - PRUNE_AFTER_MS).toISOString());
    if (pruned > 0) deps.logger.debug('Pruned the review sessions of closed pull requests', { pruned });
  }

  return {
    async list(repository, filter, signal) {
      const account = requireAccount(deps.accounts, repository.host);
      const [pulls, requested] = await Promise.all([
        deps.github.pulls(account.id, repository, signal),
        deps.github.reviewRequested(account.id, repository, signal),
      ]);
      trackClosed(repository, new Set(pulls.map((pull) => pull.number)), pulls.length < PULLS_LIST_MAX);
      const asked = new Set(requested);
      return pulls
        .map((pull) => summary(repository, pull, account.login, asked))
        .filter((pull) => filter === 'all' || (filter === 'mine' ? pull.mine : pull.reviewRequestedFromMe))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, PULLS_LIST_MAX);
    },

    async get(repository, number, signal) {
      const account = requireAccount(deps.accounts, repository.host);
      const [pull, requested] = await Promise.all([
        deps.github.pull(account.id, repository, number, signal),
        deps.github.reviewRequested(account.id, repository, signal),
      ]);
      return {
        ...summary(repository, pull, account.login, new Set(requested)),
        body: cut(pull.body, PULL_BODY_MAX),
        commits: pull.commits,
        changedFiles: pull.changedFiles,
      };
    },
  };
}
