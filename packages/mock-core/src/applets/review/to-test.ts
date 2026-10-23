import { PULLS_TO_TEST_MAX, type PullsToTest, type PullToTest } from '@suite/contracts';

import { accountFor } from '#mock-core/runtime/accounts';
import type { MockState } from '#mock-core/runtime/state';
import { installedRepos, madeAt, pullUrl, repo } from './github';
import { mockReview, session } from './sessions';

// Home's *Pull requests to test* in the mock (review Phase 2 plan §3.8): tested pull requests with new commits or a
// new base, then the ones whose review is requested from the user (GitHub's search across the repositories the App
// reaches), then the ones being tested with steps unanswered; each pull request once, newest first within a reason.

const ORDER: Record<PullToTest['reason'], number> = {
  newCommits: 0,
  baseChanged: 1,
  requested: 2,
  testing: 3,
};

export function pullsToTest(mock: MockState): PullsToTest {
  const items = new Map<string, PullToTest>();
  const add = (item: PullToTest) => {
    const key = `${item.repository.owner}/${item.repository.name}#${item.number}`;
    const held = items.get(key);
    if (!held || ORDER[item.reason] < ORDER[held.reason]) items.set(key, item);
  };
  for (const id of mockReview(mock).sessions.keys()) {
    const s = session(mock, id);
    if (s.state === 'superseded' || accountFor(mock, 'github', s.repository.host) === null) continue;
    const reason =
      s.headSha !== s.testedSha
        ? 'newCommits'
        : s.currentBaseRef !== s.baseRef
          ? 'baseChanged'
          : s.state === 'open' && s.steps.some((step) => step.result === null)
            ? 'testing'
            : null;
    if (reason === null) continue;
    add({
      repository: s.repository,
      number: s.number,
      title: s.title,
      url: pullUrl(s.repository, s.number),
      reason,
      updatedAt: s.updatedAt,
      testedSha: s.testedSha,
      headSha: s.headSha,
    });
  }
  for (const repository of installedRepos(mock)) {
    if (accountFor(mock, 'github', repository.host) === null) continue;
    let found: ReturnType<typeof repo>;
    try {
      found = repo(mock, repository);
    } catch {
      // acme/limits is over its rate limit. GitHub's search is one call per account, so the mock leaves the
      // repository out rather than calling github.com unreachable.
      continue;
    }
    for (const p of found.pulls.filter((pull) => pull.reviewRequested))
      add({
        repository,
        number: p.number,
        title: p.title,
        url: pullUrl(repository, p.number),
        reason: 'requested',
        updatedAt: madeAt(mock, p),
        testedSha: null,
        headSha: p.headSha,
      });
  }
  const sorted = [...items.values()].sort(
    (a, b) => ORDER[a.reason] - ORDER[b.reason] || b.updatedAt.localeCompare(a.updatedAt),
  );
  return {
    items: sorted.slice(0, PULLS_TO_TEST_MAX),
    truncated: sorted.length > PULLS_TO_TEST_MAX,
    unreachable: [],
  };
}
