import { brand } from '@suite/brand';
import {
  formatDeepLink,
  PULL_TITLE_MAX,
  PULLS_LIST_MAX,
  SESSIONS_LIST_MAX,
  type Account,
  type RepoRef,
  type SessionComparison,
} from '@suite/contracts';

import type { ReviewSessionRow } from '#core/store/types';
import { accountFor, type ReviewDeps } from './deps';
import type { Evidence } from './evidence/store';
import type { RawPull } from './hosting/api';
import type { Pulls } from './pulls';
import type { Retest } from './retest';
import type { Sessions } from './sessions';
import { counted, cut } from './text';

// Review Phase 2 plan §3.3 (REVIEW-10): a background reader of the tested pull requests, so a tester hears of new
// commits, a new base or a merge from any applet. Every review.refreshMinutes (none at 0), it lists each watched
// repository's open pull requests once (ETag-cached: an unchanged list costs no rate limit), reads again the sessions
// whose pull request moved (refreshHead, which windows follow), and posts a notification once per head, base and merge (the notified_* columns, so a
// restart doesn't repeat one). It only reads: it posts nothing to GitHub and starts no session or run. It keeps
// RESERVE requests of the rate limit for what the tester does, and pauses an account GitHub limited until its reset;
// nothing retries within a tick. Errors are logged by code only. Each tick also applies the screenshots' retention.

/** Sessions watched at most: the most recently changed. */
const WATCH_MAX = 50;
const WATCH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Requests of an account's rate limit the watcher leaves for the tester. */
export const RESERVE = 500;
/** How long an account waits when GitHub limited it without saying until when. */
const PAUSE_MS = 15 * 60 * 1000;
/** The first tick after start, then every review.refreshMinutes (or a minute, at 0, to see the setting change). */
const FIRST_TICK_MS = 60_000;
const MINUTE_MS = 60_000;

export interface Watcher {
  /** One pass over the watched sessions. Never rejects. */
  tick(signal: AbortSignal): Promise<void>;
}

export interface WatchParts {
  sessions: Pick<Sessions, 'refreshHead'>;
  pulls: Pick<Pulls, 'trackClosed'>;
  retest: Pick<Retest, 'compare'>;
  evidence: Pick<Evidence, 'prune'>;
}

const codeOf = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;
const short = (sha: string): string => sha.slice(0, 7);

/** What a new head brings, as the banner says it (§3.1). */
function newCommits(row: ReviewSessionRow, comparison: SessionComparison | null): string {
  const tested = `since you tested ${short(row.testedSha)}`;
  if (comparison === null) return `New commits ${tested}`;
  const { status, aheadBy, retest } = comparison;
  const commits =
    status === 'ahead' && aheadBy !== null && aheadBy > 0 ? counted(aheadBy, 'new commit') : 'New commits';
  return `${commits} ${tested} · ${retest.length === 0 ? 'nothing' : counted(retest.length, 'step')} to re-test`;
}

export function createWatcher(deps: ReviewDeps, parts: WatchParts): Watcher {
  const { store, logger } = deps;
  /** Accounts GitHub limited, until when (ISO). */
  const paused = new Map<string, string>();

  /** A deep link, never a GitHub URL: following it opens a view and reads (§4.2). */
  function link(commandId: string, payload: unknown): string | null {
    try {
      return formatDeepLink({ commandId, payload }, brand.executableName);
    } catch {
      return null;
    }
  }

  /** Posts about a session's pull request, its title opening with the repository and number: `acme/shop#128 …`. */
  function notify(row: ReviewSessionRow, title: string, body: string, to: string | null): void {
    const { owner, name } = row.repository;
    try {
      // GitHub's title is clamped and kept plain text by the notification service.
      deps.notifications.post({
        applet: 'review',
        level: 'info',
        title: `${owner}/${name}#${row.number} ${title}`,
        body,
        link: to,
        projectId: row.projectId,
        environmentKey: row.environmentKey,
      });
    } catch (error) {
      logger.warn('Posting a review notification failed', { code: codeOf(error) });
    }
  }

  /** Keeps what the watcher notified about, without counting as a change to the session. */
  const noted = (
    row: ReviewSessionRow,
    patch: Partial<Pick<ReviewSessionRow, 'notifiedSha' | 'notifiedBase' | 'notifiedMerged'>>,
  ): ReviewSessionRow => {
    store.reviewSessions.update(row.id, { ...patch, updatedAt: row.updatedAt });
    return { ...row, ...patch };
  };

  /** The open, tested sessions changed lately on a host with an account, by repository. */
  function watched(
    now: Date,
  ): Map<string, { repository: RepoRef; account: Account; rows: ReviewSessionRow[] }> {
    const since = new Date(now.getTime() - WATCH_DAYS * DAY_MS).toISOString();
    const groups = new Map<string, { repository: RepoRef; account: Account; rows: ReviewSessionRow[] }>();
    let count = 0;
    for (const row of store.reviewSessions.list({}, SESSIONS_LIST_MAX)) {
      if (count === WATCH_MAX) break;
      if (row.state === 'superseded' || row.closedAt !== null || row.updatedAt < since) continue;
      const account = accountFor(deps.accounts, row.repository.host);
      if (!account) continue;
      const { host, owner, name } = row.repository;
      const key = `${host}/${owner}/${name}`;
      const group = groups.get(key) ?? { repository: row.repository, account, rows: [] };
      group.rows.push(row);
      groups.set(key, group);
      count++;
    }
    return groups;
  }

  /** Whether the account is to be left alone now: limited by GitHub, or down to its reserve. */
  function resting(account: Account, now: string): boolean {
    const until = paused.get(account.id);
    if (until !== undefined && until > now) return true;
    paused.delete(account.id);
    const seen = deps.hosting(account.kind).rateLimit(account.id);
    return seen !== null && seen.remaining < RESERVE && seen.resetAt > now;
  }

  /**
   * A session whose pull request is in the open list. When the list shows it moved, the session reads it again
   * (refreshHead stores the head, base and title, so windows follow); then a new head and a new base are notified.
   */
  async function follow(
    account: Account,
    row: ReviewSessionRow,
    listed: RawPull,
    signal: AbortSignal,
  ): Promise<void> {
    const moved =
      listed.headSha !== row.headSha ||
      listed.baseRef !== (row.currentBaseRef ?? row.baseRef) ||
      cut(listed.title, PULL_TITLE_MAX) !== row.title;
    let current = moved ? await parts.sessions.refreshHead(row, account, signal) : row;
    if (current.state === 'superseded') return;
    const { headSha, title } = current;
    const base = current.currentBaseRef ?? current.baseRef;
    const open = link('review.testPullRequest', { pr: listed.url });
    if (headSha !== current.testedSha && headSha !== current.notifiedSha) {
      let comparison: SessionComparison | null = null;
      try {
        comparison = await parts.retest.compare(current.id, signal);
      } catch (error) {
        // A limit pauses the account; anything else (a checklist gone from the base) still notifies, without counts.
        if (codeOf(error) === 'RATE_LIMITED') throw error;
      }
      notify(current, `${title} has new commits`, newCommits(current, comparison), open);
      current = noted(current, { notifiedSha: headSha });
    }
    if (base !== current.baseRef && base !== current.notifiedBase) {
      const was =
        current.state === 'submitted'
          ? `You signed it off for ${current.baseRef}.`
          : `You tested it against ${current.baseRef}.`;
      notify(current, `${title} now targets ${base}`, was, open);
      noted(current, { notifiedBase: base });
    }
  }

  /** A session whose pull request left a complete open list: merged, or closed. */
  async function left(account: Account, row: ReviewSessionRow, signal: AbortSignal): Promise<void> {
    if (row.notifiedMerged) return;
    const pull = await deps.hosting(account.kind).pull(account.id, row.repository, row.number, signal);
    if (pull.state !== 'closed' || !pull.merged) return;
    const approval = pull.mergeSha === null ? null : link('review.approvalFor', { sha: pull.mergeSha });
    const title = cut(pull.title, PULL_TITLE_MAX);
    notify(row, `${title} was merged`, `You tested ${short(row.testedSha)}.`, approval);
    noted(row, { notifiedMerged: true });
  }

  async function watchRepository(
    account: Account,
    repository: RepoRef,
    rows: readonly ReviewSessionRow[],
    signal: AbortSignal,
  ): Promise<void> {
    const pulls = await deps.hosting(account.kind).pulls(account.id, repository, signal);
    const open = new Map(pulls.map((pull) => [pull.number, pull]));
    // One of 100 can't tell a closed pull request from an older one (trackClosed).
    const complete = pulls.length < PULLS_LIST_MAX;
    for (const row of rows) {
      if (signal.aborted) return;
      const pull = open.get(row.number);
      try {
        if (pull) await follow(account, row, pull, signal);
        else if (complete) await left(account, row, signal);
      } catch (error) {
        if (codeOf(error) === 'RATE_LIMITED') throw error;
        logger.debug('The review watcher skipped a session', { sessionId: row.id, code: codeOf(error) });
      }
    }
    parts.pulls.trackClosed(repository, new Set(open.keys()), complete);
  }

  return {
    async tick(signal) {
      await parts.evidence.prune();
      if (store.settings.get()['review.refreshMinutes'] === 0) return;
      for (const { repository, account, rows } of watched(deps.now()).values()) {
        if (signal.aborted) return;
        const now = deps.now();
        if (resting(account, now.toISOString())) continue;
        try {
          await watchRepository(account, repository, rows, signal);
        } catch (error) {
          if (codeOf(error) === 'RATE_LIMITED') {
            const resetAt = (error as { data?: { resetAt?: unknown } }).data?.resetAt;
            paused.set(
              account.id,
              typeof resetAt === 'string' ? resetAt : new Date(now.getTime() + PAUSE_MS).toISOString(),
            );
          }
          logger.debug('The review watcher couldn’t read a repository', { code: codeOf(error) });
        }
      }
    },
  };
}

/**
 * Runs `tick` FIRST_TICK_MS after start, then every `minutes()` minutes as the setting is then (every minute at 0,
 * when the tick itself polls nothing), each after the last one finished. The timer doesn't keep the process alive;
 * close stops it and aborts a tick that is running.
 */
export function scheduleTicks(
  tick: (signal: AbortSignal) => Promise<void>,
  minutes: () => number,
): { close(): void } {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (ms: number): void => {
    if (controller.signal.aborted) return;
    timer = setTimeout(() => {
      void tick(controller.signal)
        .catch(() => undefined)
        .finally(() => schedule((minutes() || 1) * MINUTE_MS));
    }, ms);
    timer.unref?.();
  };
  schedule(FIRST_TICK_MS);
  return {
    close() {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
    },
  };
}
