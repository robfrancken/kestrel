import type { ChecklistChoice, RepoRef } from '@suite/contracts';

import { MOCK_LOGIN } from '#mock-core/runtime/accounts';
import type { MockAppletSetup, MockState } from '#mock-core/runtime/state';
import { MOCK_GITLAB_HOST, MOCK_HOST, sha, type MockPull } from '#mock-core/fixtures/review';
import { TINY_PNG } from './evidence';
import { mockGitHub, nextPostedId, pullKey, pullUrl, repo } from './github';
import { mockReview, newSession } from './sessions';

// The `review` scenario's history (review design §5.2): #131 was approved two commits before its head, so its row says
// "Tested 2 commits ago" and its panel offers Start over (Phase 2: Update, with the refunds step to re-test, and two
// screenshots on it). acme/docs' #12 was approved against release and then retargeted to main (Phase 2: Approve
// waits for Update, and Withdraw is offered). Review Phase 3 (plan §6.7): on gitlab.com, acme/web/storefront's !14 has
// an exploratory session, paused at 12 minutes, with four notes. Nothing is persisted: like the GitHub it tests
// against, the mock's review state starts again on every load.

/** A session with every step passed and signed off with Approve, on the pull request as it was at `at`. */
function approvedSession(
  mock: MockState,
  repository: RepoRef,
  at: MockPull,
  checklist: ChecklistChoice,
  browser: string,
) {
  const tested = newSession(
    mock,
    {
      repository,
      number: at.number,
      checklist,
      login: MOCK_LOGIN.login,
      projectId: null,
      environmentKey: null,
    },
    at,
  );
  for (const step of tested.steps) step.result = 'pass';
  const url = pullUrl(repository, at.number);
  const [review, comment, record] = [nextPostedId(mock), nextPostedId(mock), nextPostedId(mock)];
  mockGitHub(mock).comments.set(pullKey(repository, at.number), {
    id: comment,
    url: `${url}#issuecomment-${comment}`,
  });
  tested.environment.browser = browser;
  tested.state = 'submitted';
  tested.submissions.push({
    id: mock.id(),
    sessionId: tested.id,
    verdict: 'approve',
    sha: tested.testedSha,
    state: 'posted',
    review: { id: review, url: `${url}#pullrequestreview-${review}` },
    record: {
      kind: 'checkRun',
      id: record,
      url: `https://github.com/${repository.owner}/${repository.name}/runs/${record}`,
    },
    comment: { id: comment, url: `${url}#issuecomment-${comment}` },
    error: null,
    at: tested.createdAt,
    external: null,
    unapproved: null,
  });
  mockReview(mock).sessions.set(tested.id, tested);
  return tested;
}

const setupReview: MockAppletSetup = (mock) => {
  if (!mock.scenario.accounts) return;
  const shop = { host: MOCK_HOST, owner: 'acme', name: 'shop' };
  const vat = repo(mock, shop).pulls.find((p) => p.number === 131)!;
  const tested = approvedSession(
    mock,
    shop,
    { ...vat, headSha: sha('5c4d3e2') },
    { kind: 'file', id: 'smoke' },
    'Safari',
  );
  for (const id of [mock.id(), mock.id()])
    mockReview(mock).evidence.set(id, {
      evidence: {
        id,
        sessionId: tested.id,
        stepId: 'refunds',
        mime: 'image/png',
        bytes: atob(TINY_PNG).length,
        width: 1,
        height: 1,
        sha: tested.testedSha,
        createdAt: tested.createdAt,
      },
      data: TINY_PNG,
    });

  const docs = { host: MOCK_HOST, owner: 'acme', name: 'docs' };
  const guide = repo(mock, docs).pulls.find((p) => p.number === 12)!;
  approvedSession(mock, docs, { ...guide, baseRef: 'release' }, { kind: 'builtIn' }, 'Firefox');

  const storefront = { host: MOCK_GITLAB_HOST, owner: 'acme/web', name: 'storefront' };
  const explore = newSession(mock, {
    repository: storefront,
    number: 14,
    checklist: {
      kind: 'explore',
      charter: 'Explore the basket with discount codes and stock limits',
      minutes: 45,
    },
    login: MOCK_LOGIN.login,
    projectId: null,
    environmentKey: null,
  });
  explore.explore = { ...explore.explore!, elapsedMs: 12 * 60_000 };
  explore.target = { kind: 'url', url: 'http://storefront.localhost:8180/basket' };
  mockReview(mock).sessions.set(explore.id, explore);
  const notes = [
    ['bug', 'A second discount code replaces the first without saying so', 180_000],
    ['bug', 'The basket total ignores stock limits until checkout', 420_000],
    ['question', 'Should an expired code show a message, or just fail?', 540_000],
    ['idea', 'Show how much a code saved next to the total', 660_000],
  ] as const;
  for (const [kind, text, elapsedMs] of notes) {
    const id = mock.id();
    mockReview(mock).notes.set(id, {
      id,
      sessionId: explore.id,
      kind,
      text,
      evidenceId: null,
      at: explore.createdAt,
      elapsedMs,
    });
  }
};

export default setupReview;
