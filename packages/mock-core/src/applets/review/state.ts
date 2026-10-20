import { MOCK_LOGIN } from '#mock-core/runtime/accounts';
import type { MockAppletSetup } from '#mock-core/runtime/state';
import { MOCK_HOST, sha } from '#mock-core/fixtures/review';
import { mockGitHub, nextPostedId, pullKey, pullUrl } from './github';
import { mockReview, newSession } from './sessions';

// The `review` scenario's history (review design §5.2): #131 was approved two commits before its head, so its row says
// "Tested 2 commits ago" and its panel offers Start over. Nothing is persisted: like the GitHub it tests against, the
// mock's review state starts again on every load.

const setupReview: MockAppletSetup = (mock) => {
  if (!mock.scenario.accounts) return;
  const repository = { host: MOCK_HOST, owner: 'acme', name: 'shop' };
  const vat = mockGitHub(mock).repos[0]!.pulls.find((p) => p.number === 131)!;
  const tested = newSession(
    mock,
    {
      repository,
      number: 131,
      checklist: { kind: 'file', id: 'smoke' },
      login: MOCK_LOGIN.login,
      projectId: null,
      environmentKey: null,
    },
    { ...vat, headSha: sha('5c4d3e2') },
  );
  for (const step of tested.steps) step.result = 'pass';
  const url = pullUrl(repository, 131);
  const [review, comment, record] = [nextPostedId(mock), nextPostedId(mock), nextPostedId(mock)];
  mockGitHub(mock).comments.set(pullKey(repository, 131), {
    id: comment,
    url: `${url}#issuecomment-${comment}`,
  });
  tested.environment.browser = 'Safari';
  tested.state = 'submitted';
  tested.submissions.push({
    id: mock.id(),
    sessionId: tested.id,
    verdict: 'approve',
    sha: tested.testedSha,
    state: 'posted',
    review: { id: review, url: `${url}#pullrequestreview-${review}` },
    record: { kind: 'checkRun', id: record, url: `https://github.com/acme/shop/runs/${record}` },
    comment: { id: comment, url: `${url}#issuecomment-${comment}` },
    error: null,
    at: tested.createdAt,
  });
  mockReview(mock).sessions.set(tested.id, tested);
};

export default setupReview;
