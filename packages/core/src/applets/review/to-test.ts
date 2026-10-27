import {
  PULL_TITLE_MAX,
  PULLS_TO_TEST_MAX,
  SESSIONS_LIST_MAX,
  URL_MAX,
  type Account,
  type PullsToTest,
  type PullToTest,
  type RepoRef,
} from '@suite/contracts';

import type { ReviewSessionRow } from '#core/store/types';
import type { ReviewDeps } from './deps';
import type { RawSearchPull } from './hosting/api';
import { cut } from './text';

// Review Phase 2 plan §3.8 (REVIEW-16): Home's *Pull requests to test*, across repositories. Tested pull requests come
// from the store, which the watcher keeps up to date (§3.3); review requests from GitHub's search, one per account.
// Search has its own rate limit (30 a minute), so an account's answer is kept a minute: Home asks again on every
// change of a session or an account.

const ORDER: Record<PullToTest['reason'], number> = {
  newCommits: 0,
  baseChanged: 1,
  requested: 2,
  testing: 3,
};

const SEARCH_KEPT_MS = 60_000;

/** Why a tested pull request waits for the tester, or null when it doesn't. */
function reasonOf(row: ReviewSessionRow): PullToTest['reason'] | null {
  if (row.headSha !== row.testedSha) return 'newCommits';
  if ((row.currentBaseRef ?? row.baseRef) !== row.baseRef) return 'baseChanged';
  return row.state === 'open' && row.steps.length > 0 ? 'testing' : null;
}

/** A pull request's page on its host, as GitHub serves it. */
const pullPage = (repository: RepoRef, number: number): string =>
  `https://${repository.host}/${repository.owner}/${repository.name}/pull/${number}`;

export interface ToTest {
  toTest(signal: AbortSignal): Promise<PullsToTest>;
}

export function createToTest(deps: ReviewDeps): ToTest {
  const { store } = deps;
  const searches = new Map<string, { at: number; pulls: RawSearchPull[] }>();

  async function requested(account: Account, signal: AbortSignal): Promise<RawSearchPull[]> {
    const now = deps.now().getTime();
    const kept = searches.get(account.id);
    if (kept && now - kept.at < SEARCH_KEPT_MS) return kept.pulls;
    const pulls = await deps.hosting(account.kind).searchRequested(account.id, account.host, signal);
    searches.set(account.id, { at: now, pulls });
    return pulls;
  }

  /** Whether a tested session has a step without a result. */
  const unanswered = (row: ReviewSessionRow): boolean => {
    const answered = new Set(
      store.reviewResults
        .list(row.id)
        .filter((result) => result.result !== null)
        .map((result) => result.stepId),
    );
    return row.steps.some((step) => !answered.has(step.id));
  };

  return {
    async toTest(signal) {
      const accounts = deps.accounts.list().filter((account) => account.kind === 'github');
      const hosts = new Set(accounts.map((account) => account.host));
      const items = new Map<string, PullToTest>();
      const add = (item: PullToTest): void => {
        const { host, owner, name } = item.repository;
        const key = `${host}/${owner}/${name}#${item.number}`;
        const held = items.get(key);
        if (!held || ORDER[item.reason] < ORDER[held.reason]) items.set(key, item);
      };

      for (const row of store.reviewSessions.list({}, SESSIONS_LIST_MAX)) {
        if (row.state === 'superseded' || row.closedAt !== null || !hosts.has(row.repository.host)) continue;
        const reason = reasonOf(row);
        if (reason === null || (reason === 'testing' && !unanswered(row))) continue;
        add({
          repository: row.repository,
          number: row.number,
          title: cut(row.title, PULL_TITLE_MAX),
          url: pullPage(row.repository, row.number),
          reason,
          updatedAt: row.updatedAt,
          testedSha: row.testedSha,
          headSha: row.headSha,
        });
      }

      const unreachable: string[] = [];
      await Promise.all(
        accounts.map(async (account) => {
          try {
            for (const pull of await requested(account, signal))
              if (pull.url.length <= URL_MAX)
                add({
                  repository: pull.repository,
                  number: pull.number,
                  title: cut(pull.title, PULL_TITLE_MAX),
                  url: pull.url,
                  reason: 'requested',
                  updatedAt: pull.updatedAt,
                  testedSha: null,
                  headSha: null,
                });
          } catch (error) {
            unreachable.push(account.host);
            deps.logger.debug('GitHub’s search for review requests failed', {
              code: (error as { code?: unknown } | null)?.code,
            });
          }
        }),
      );

      const sorted = [...items.values()].sort(
        (a, b) => ORDER[a.reason] - ORDER[b.reason] || b.updatedAt.localeCompare(a.updatedAt),
      );
      return {
        items: sorted.slice(0, PULLS_TO_TEST_MAX),
        truncated: sorted.length > PULLS_TO_TEST_MAX,
        unreachable: unreachable.sort(),
      };
    },
  };
}
