import { PREVIEW_TTL_MS, SUMMARY_COMMENT_MARKER, type Verdict } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { ana, findingRow, harness, sessionEvents, sha, shop, type Harness } from './fakes';

// Review design §3.5: preview, then post exactly what was previewed: the review, the summary comment, then the check
// run (or, with a token, a commit status), each recorded as it succeeds; Retry the rest posts only what is missing.

async function passed(h: Harness, number = 128) {
  // #134's base (release/1.x) has no project file, so it is tested with the built-in checklist.
  const checklist =
    number === 134 ? ({ kind: 'builtIn' } as const) : ({ kind: 'file', id: 'smoke' } as const);
  const session = await h.service.sessions.start({ repository: shop, number, checklist }, h.signal);
  for (const step of session.steps)
    h.service.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
  return session;
}

const preview = (h: Harness, sessionId: string, verdict: Verdict = 'approve', summary = '') =>
  h.service.submit.preview({ sessionId, verdict, summary }, h.signal);

describe('review.submit.preview', () => {
  it('refuses a verdict the session can’t take, saying why', async () => {
    const h = harness();
    const open = await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    await expect(preview(h, open.id)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'stepsUnanswered' },
    });
    h.service.sessions.setStep({ sessionId: open.id, stepId: open.steps[0]!.id, result: 'fail' });
    for (const step of open.steps.slice(1))
      h.service.sessions.setStep({ sessionId: open.id, stepId: step.id, result: 'pass' });
    await expect(preview(h, open.id)).rejects.toMatchObject({ data: { reason: 'stepsFailed' } });

    const own = await passed(h, 134);
    for (const verdict of ['approve', 'requestChanges'] as const)
      await expect(preview(h, own.id, verdict)).rejects.toMatchObject({ data: { reason: 'ownPullRequest' } });
    expect((await preview(h, own.id, 'comment')).warnings).toContain('ownPullRequest');
  });

  it('warns about what the sign-off can’t do', async () => {
    const h = harness([{ ...ana, auth: 'token' }]);
    h.github.canPush = false;
    const session = await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    h.service.sessions.setStep({ sessionId: session.id, stepId: session.steps[0]!.id, result: 'blocked' });
    h.github.pullRequests[0]!.headSha = sha('b');
    const shown = await preview(h, session.id, 'requestChanges');
    expect(shown.warnings).toEqual([
      'headMoved',
      'noWriteAccess',
      'stepsUnanswered',
      'blockedSteps',
      'tokenNoChecks',
    ]);
    expect(shown).toMatchObject({ testedSha: sha('a'), headSha: sha('b'), comment: { mode: 'create' } });
  });
});

// Hunt 6, design call 16: the sign-off names the findings filed in the session.
describe('the findings in a sign-off', () => {
  it('lists the session’s findings in the summary comment and the check run', async () => {
    const h = harness();
    const session = await passed(h);
    h.store.reviewFindings.insert(findingRow(session, session.steps[1]!.id, { title: 'Totals off by one' }));
    const shown = await preview(h, session.id);
    const line = `**Findings filed in this session** (1)\n- Totals off by one · step 2, ${session.steps[1]!.title}`;
    expect(shown.comment.body).toContain(line);
    expect(JSON.stringify(shown.record)).toContain(JSON.stringify(line).slice(1, -1));
  });
});

describe('review.submit.post', () => {
  it('posts the review, then the summary comment, then the check run, all on the tested commit', async () => {
    const h = harness();
    const session = await passed(h);
    const shown = await preview(h, session.id, 'approve', 'Lovely.');
    const submission = await h.service.submit.post(
      { sessionId: session.id, previewHash: shown.previewHash },
      h.signal,
    );

    expect(h.github.posts.map((p) => p.kind)).toEqual(['review', 'comment', 'checkRun']);
    const [review, comment, checkRun] = h.github.posts;
    expect(review).toMatchObject({
      number: 128,
      sha: sha('a'),
      data: { event: 'APPROVE', body: shown.review.body },
    });
    expect(comment?.data).toEqual({ id: null, body: shown.comment.body });
    expect(checkRun).toMatchObject({
      sha: sha('a'),
      data: {
        name: 'QA',
        conclusion: 'success',
        title: shown.record.kind === 'checkRun' ? shown.record.title : '',
        detailsUrl: submission.comment?.url,
      },
    });
    expect(submission).toMatchObject({
      verdict: 'approve',
      sha: sha('a'),
      state: 'posted',
      error: null,
      review: { url: expect.stringMatching(/#pullrequestreview-/) as string },
      comment: { url: expect.stringMatching(/#issuecomment-/) as string },
      record: { kind: 'checkRun', url: expect.stringMatching(/\/runs\//) as string },
    });
    const read = await h.service.sessions.get(session.id, h.signal);
    expect(read).toMatchObject({ state: 'submitted', submissions: [submission] });
    expect(sessionEvents(h).at(-1)).toEqual({ sessionId: session.id, reason: 'submitted' });
    expect((await h.service.pulls.get(shop, 128, h.signal)).lastSession).toMatchObject({
      verdict: 'approve',
      state: 'submitted',
    });
  });

  it('updates the same summary comment when signing off again, and lists the earlier sign-off in it', async () => {
    const h = harness();
    const session = await passed(h);
    const first = await preview(h, session.id);
    const posted = await h.service.submit.post(
      { sessionId: session.id, previewHash: first.previewHash },
      h.signal,
    );
    const again = await preview(h, session.id, 'requestChanges');
    expect(again.comment.mode).toBe('update');
    expect(again.comment.body).toContain('**Earlier sign-offs**\n- Approved on aaaaaaa, 2026-10-21');
    const second = await h.service.submit.post(
      { sessionId: session.id, previewHash: again.previewHash },
      h.signal,
    );
    expect(second.comment?.id).toBe(posted.comment?.id);
    expect(second.record?.id).not.toBe(posted.record?.id);
    expect(h.github.comments).toHaveLength(1);
    expect(h.github.posts.filter((p) => p.kind === 'checkRun').map((p) => p.data['conclusion'])).toEqual([
      'success',
      'failure',
    ]);
  });

  it("never edits another tester's marked comment", async () => {
    const h = harness();
    h.github.comments.push({
      id: '1',
      url: 'https://github.com/acme/shop/pull/128#issuecomment-1',
      body: `${SUMMARY_COMMENT_MARKER}\nby cy`,
      login: 'cy',
      number: 128,
    });
    const session = await passed(h);
    const shown = await preview(h, session.id);
    expect(shown.comment.mode).toBe('create');
    await h.service.submit.post({ sessionId: session.id, previewHash: shown.previewHash }, h.signal);
    expect(h.github.comments.map((c) => c.login)).toEqual(['cy', 'ana']);
    expect(h.github.comments[0]?.body).toBe(`${SUMMARY_COMMENT_MARKER}\nby cy`);
  });

  it('signed in with a token, posts a commit status instead of a check run, and nothing for Comment only', async () => {
    const h = harness([{ ...ana, auth: 'token' }]);
    const session = await passed(h);
    const approve = await preview(h, session.id);
    expect(approve.record).toEqual({
      kind: 'status',
      context: 'QA',
      state: 'success',
      description: '2 of 2 passed · base main',
    });
    const approved = await h.service.submit.post(
      { sessionId: session.id, previewHash: approve.previewHash },
      h.signal,
    );
    expect(approved.record).toEqual({ kind: 'status', id: expect.any(String) as string, url: null });
    expect(h.github.posts.at(-1)).toMatchObject({
      kind: 'status',
      sha: sha('a'),
      data: { context: 'QA', state: 'success', targetUrl: approved.comment?.url },
    });
    const comment = await preview(h, session.id, 'comment');
    const commented = await h.service.submit.post(
      { sessionId: session.id, previewHash: comment.previewHash },
      h.signal,
    );
    expect(commented).toMatchObject({ state: 'posted', record: null });
    expect(h.github.calls).not.toContain('createCheckRun');
    expect(h.github.calls.filter((c) => c === 'createStatus')).toHaveLength(1);
  });

  it('posts only what was previewed: an unknown hash, a changed result or an old preview needs a new one', async () => {
    const h = harness();
    const session = await passed(h);
    const shown = await preview(h, session.id);
    await expect(
      h.service.submit.post({ sessionId: session.id, previewHash: 'e'.repeat(64) }, h.signal),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'missing' } });
    h.service.sessions.setStep({ sessionId: session.id, stepId: session.steps[0]!.id, result: 'na' });
    await expect(
      h.service.submit.post({ sessionId: session.id, previewHash: shown.previewHash }, h.signal),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });

    const later = await preview(h, session.id);
    h.clock.now = new Date(h.clock.now.getTime() + PREVIEW_TTL_MS + 1);
    await expect(
      h.service.submit.post({ sessionId: session.id, previewHash: later.previewHash }, h.signal),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'expired' } });
    expect(h.github.posts).toEqual([]);
  });

  it('ties the preview to the head the user saw: a push after it needs a new preview', async () => {
    const h = harness();
    const session = await passed(h);
    const shown = await preview(h, session.id);
    h.github.pullRequests[0]!.headSha = sha('b');
    await expect(
      h.service.submit.post(
        { sessionId: session.id, previewHash: shown.previewHash, acknowledge: ['headMoved'] },
        h.signal,
      ),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'mismatch' } });
  });

  it('refuses a moved head until it is acknowledged, then posts on the tested commit', async () => {
    const h = harness();
    const session = await passed(h);
    h.github.pullRequests[0]!.headSha = sha('b');
    const shown = await preview(h, session.id);
    expect(shown.warnings).toContain('headMoved');
    await expect(
      h.service.submit.post({ sessionId: session.id, previewHash: shown.previewHash }, h.signal),
    ).rejects.toMatchObject({ code: 'REVIEW_STALE', data: { testedSha: sha('a'), headSha: sha('b') } });
    const posted = await h.service.submit.post(
      { sessionId: session.id, previewHash: shown.previewHash, acknowledge: ['headMoved'] },
      h.signal,
    );
    expect(posted.sha).toBe(sha('a'));
    expect(h.github.posts.filter((p) => p.sha !== undefined).every((p) => p.sha === sha('a'))).toBe(true);
  });

  it('posts a preview once, even when Post is pressed twice', async () => {
    const h = harness();
    const session = await passed(h);
    const shown = await preview(h, session.id);
    const post = () =>
      h.service.submit.post({ sessionId: session.id, previewHash: shown.previewHash }, h.signal);
    const [first, second] = await Promise.allSettled([post(), post()]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'PREVIEW_REQUIRED' } });
    expect(h.github.posts.filter((p) => p.kind === 'review')).toHaveLength(1);
  });

  it('stops at a failed part as partial, and Retry the rest posts only what is missing, also after a restart', async () => {
    const h = harness();
    const session = await passed(h);
    const shown = await preview(h, session.id);
    h.github.failNext('createCheckRun', {
      code: 'REMOTE_FORBIDDEN',
      message: 'Resource not accessible by integration',
      retryable: false,
      data: { reason: 'permission' },
    });
    const partial = await h.service.submit.post(
      { sessionId: session.id, previewHash: shown.previewHash },
      h.signal,
    );
    expect(partial).toMatchObject({
      state: 'partial',
      record: null,
      error: { code: 'REMOTE_FORBIDDEN', data: { reason: 'permission' } },
    });
    expect(partial.review).not.toBeNull();
    expect(partial.comment).not.toBeNull();
    expect((await h.service.sessions.get(session.id, h.signal)).state).toBe('open');

    // A new core over the same store: the previews are gone, the posted text isn't.
    const restarted = h.restarted();
    const before = h.github.posts.length;
    const retried = await restarted.submit.post({ sessionId: session.id, retry: partial.id }, h.signal);
    expect(h.github.posts.slice(before).map((p) => p.kind)).toEqual(['checkRun']);
    expect(retried).toMatchObject({ id: partial.id, state: 'posted', error: null, review: partial.review });
    expect(h.github.posts.at(-1)?.data['summary']).toBe(
      shown.record.kind === 'checkRun' ? shown.record.summary : '',
    );
    expect((await restarted.sessions.get(session.id, h.signal)).state).toBe('submitted');

    // Retrying a posted submission posts nothing.
    expect(await restarted.submit.post({ sessionId: session.id, retry: partial.id }, h.signal)).toEqual(
      retried,
    );
    expect(h.github.posts.length).toBe(before + 1);
    await expect(
      restarted.submit.post({ sessionId: session.id, retry: 'nope' }, h.signal),
    ).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('refuses to retry the rest of an Approve once the pull request targets another base (security review of #301)', async () => {
    const h = harness();
    const session = await passed(h);
    const shown = await preview(h, session.id);
    h.github.failNext('createCheckRun', { code: 'NETWORK', message: 'Offline', retryable: true });
    const partial = await h.service.submit.post(
      { sessionId: session.id, previewHash: shown.previewHash },
      h.signal,
    );
    expect(partial.state).toBe('partial');
    h.github.pullRequests.find((p) => p.number === 128)!.baseRef = 'release/1.x';
    const before = h.github.posts.length;
    await expect(
      h.service.submit.post({ sessionId: session.id, retry: partial.id }, h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'baseChanged' } });
    expect(h.github.posts.length).toBe(before);
    expect((await h.service.sessions.get(session.id, h.signal)).currentBaseRef).toBe('release/1.x');
  });

  it('retries only as the account that posted it, since the text says who tested', async () => {
    const h = harness();
    const session = await passed(h);
    const shown = await preview(h, session.id);
    h.github.failNext('createCheckRun', { code: 'TIMEOUT', message: 'Timed out', retryable: true });
    const partial = await h.service.submit.post(
      { sessionId: session.id, previewHash: shown.previewHash },
      h.signal,
    );
    h.accounts.accounts[0] = { ...ana, id: 'acc-bob', login: 'bob' };
    const before = h.github.posts.length;
    await expect(
      h.service.submit.post({ sessionId: session.id, retry: partial.id }, h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', message: expect.stringContaining('@ana') as string });
    expect(h.github.posts.length).toBe(before);
    // Logins compare without case, as GitHub's do.
    h.accounts.accounts[0] = { ...ana, login: 'ANA' };
    expect(await h.service.submit.post({ sessionId: session.id, retry: partial.id }, h.signal)).toMatchObject(
      {
        state: 'posted',
      },
    );
  });

  it('keeps the error a failed part gives, as a SuiteError without anything else', async () => {
    const h = harness();
    const session = await passed(h);
    const shown = await preview(h, session.id);
    h.github.failNext('createReview', new Error('socket hang up at https://api.github.com?token=x'));
    const partial = await h.service.submit.post(
      { sessionId: session.id, previewHash: shown.previewHash },
      h.signal,
    );
    expect(partial).toMatchObject({
      state: 'partial',
      review: null,
      comment: null,
      error: { code: 'INTERNAL' },
    });
    expect(JSON.stringify(partial.error)).not.toContain('token');
  });
});
