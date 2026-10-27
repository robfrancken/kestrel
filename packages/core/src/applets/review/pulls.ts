import {
  PULL_BODY_MAX,
  PULL_TITLE_MAX,
  pullCheckboxes,
  PULLS_LIST_MAX,
  SESSIONS_LIST_MAX,
  type PullDetail,
  type PullFilter,
  type PullSummary,
  type RepoRef,
} from '@suite/contracts';

import { requireAccount, sameLogin, type ReviewDeps } from './deps';
import { removeRowFiles } from './evidence/files';
import { sessionsExpireBefore } from './evidence/retention';
import type { RawPull } from './hosting/api';
import type { Sessions } from './sessions';
import { cut } from './text';

// Review design §2.1 item 4: the 100 most recently updated open pull requests (the GitHub client answers a refresh
// that finds nothing new from its ETag cache), filtered here: GitHub's search names the ones whose review is requested
// from the user or one of their teams, and "mine" is the author's login. A refresh also notes which tested pull
// requests have closed, and prunes their sessions 90 days later, or after review.evidence.retentionDays when that is
// longer (§3.3, Phase 2 plan §1.2 item 11).

export interface Pulls {
  list(repository: RepoRef, filter: PullFilter, signal: AbortSignal): Promise<PullSummary[]>;
  get(repository: RepoRef, number: number, signal: AbortSignal): Promise<PullDetail>;
  /**
   * Notes which of the repository's sessions are closed, from its open pull requests (only a complete list says),
   * and prunes the sessions closed long ago: on a refresh, and by the watcher (Phase 2 plan §3.3).
   */
  trackClosed(repository: RepoRef, open: ReadonlySet<number>, complete: boolean): void;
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
    const before = sessionsExpireBefore(store, now);
    // Their screenshots' rows go with them; the files go after (the sweep at start takes any left).
    const evidence = store.reviewEvidence.olderThan(before);
    const pruned = store.reviewSessions.pruneClosed(before);
    void removeRowFiles(deps, evidence);
    if (pruned > 0) deps.logger.debug('Pruned the review sessions of closed pull requests', { pruned });
  }

  return {
    trackClosed,
    async list(repository, filter, signal) {
      const account = requireAccount(deps.accounts, repository.host);
      const [pulls, requested] = await Promise.all([
        deps.hosting(account.kind).pulls(account.id, repository, signal),
        deps.hosting(account.kind).reviewRequested(account.id, repository, signal),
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
        deps.hosting(account.kind).pull(account.id, repository, number, signal),
        deps.hosting(account.kind).reviewRequested(account.id, repository, signal),
      ]);
      const body = cut(pull.body, PULL_BODY_MAX);
      return {
        ...summary(repository, pull, account.login, new Set(requested)),
        body,
        commits: pull.commits,
        changedFiles: pull.changedFiles,
        // Review Phase 2 plan §3.6: the body's own checkboxes, which PR 3 turns into steps.
        checkboxes: pullCheckboxes(body),
      };
    },
  };
}
