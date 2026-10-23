import { PULLS_LIST_MAX, pullCheckboxes, type PullSummary } from '@suite/contracts';

import { requireAccount } from '#mock-core/runtime/accounts';
import { defineMockHandlers } from '#mock-core/runtime/define';
import type { MockState } from '#mock-core/runtime/state';
import type { MockPull } from '#mock-core/fixtures/review';
import { baseChecklists, madeAt, pull, pullUrl, repo } from '../github';
import { lastSession } from '../sessions';
import { pullsToTest } from '../to-test';

// Open pull requests and their base branch's checklists (review design §2.1 items 4 and 6), from the mock's GitHub.

function summarise(
  mock: MockState,
  repository: PullSummary['repository'],
  p: MockPull,
  login: string,
): PullSummary {
  return {
    repository,
    number: p.number,
    title: p.title,
    url: pullUrl(repository, p.number),
    author: { ...p.author },
    headRef: p.headRef,
    headSha: p.headSha,
    baseRef: p.baseRef,
    fork: p.fork,
    draft: p.draft,
    updatedAt: madeAt(mock, p),
    reviewRequestedFromMe: p.reviewRequested,
    mine: p.author.login === login,
    lastSession: lastSession(mock, repository, p.number),
  };
}

export default defineMockHandlers({
  'review.pulls.list': ({ repository, filter }, { mock }) => {
    const { login } = requireAccount(mock, repository.host);
    return repo(mock, repository)
      .pulls.map((p) => summarise(mock, repository, p, login))
      .filter((p) => filter === 'all' || (filter === 'mine' ? p.mine : p.reviewRequestedFromMe))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, PULLS_LIST_MAX);
  },

  'review.pulls.get': ({ repository, number }, { mock }) => {
    const { login } = requireAccount(mock, repository.host);
    const p = pull(mock, repository, number);
    return {
      ...summarise(mock, repository, p, login),
      body: p.body,
      commits: p.commits,
      changedFiles: p.changedFiles,
      checkboxes: pullCheckboxes(p.body),
    };
  },

  // Review Phase 2 plan §3.8: Home's list across repositories.
  'review.pulls.toTest': (_params, { mock }) => pullsToTest(mock),

  'review.checklists.list': ({ repository, baseRef }, { mock }) => {
    requireAccount(mock, repository.host);
    return baseChecklists(mock, repository, baseRef);
  },
});
