import { PREVIEW_TTL_MS } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { ana, harness, sha, shop, type Harness } from './fakes';

// Review Phase 2 plan §3.2: after a retarget, the tester can withdraw the QA check they posted, with one previewed
// failure record on the head their Approve was posted on. No review, no comment.

const pull128 = (h: Harness) => h.github.pullRequests.find((p) => p.number === 128)!;

/** #128 signed off with Approve on main, then retargeted to release/1.x. */
async function approvedThenRetargeted(h: Harness) {
  const session = await h.service.sessions.start(
    { repository: shop, number: 128, checklist: { kind: 'builtIn' } },
    h.signal,
  );
  for (const step of session.steps)
    h.service.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
  const preview = await h.service.submit.preview(
    { sessionId: session.id, verdict: 'approve', summary: '' },
    h.signal,
  );
  await h.service.submit.post({ sessionId: session.id, previewHash: preview.previewHash }, h.signal);
  pull128(h).baseRef = 'release/1.x';
  return session;
}

describe('withdrawing the QA check', () => {
  it('previews a failure check run on the approved head, and posts exactly that', async () => {
    const h = harness();
    const session = await approvedThenRetargeted(h);
    const preview = await h.service.withdraw.preview(session.id, h.signal);
    expect(preview).toMatchObject({
      sha: sha('a'),
      record: { kind: 'checkRun', name: 'QA', conclusion: 'failure', title: 'Base changed: test again' },
    });
    expect(preview.record.kind === 'checkRun' ? preview.record.summary : '').toContain('main');
    const before = h.github.posts.length;
    const posted = await h.service.withdraw.post(
      { sessionId: session.id, previewHash: preview.previewHash },
      h.signal,
    );
    expect(posted.record).toMatchObject({ kind: 'checkRun', id: expect.any(String) as string });
    const sent = h.github.posts.slice(before);
    expect(sent).toEqual([expect.objectContaining({ kind: 'checkRun', sha: sha('a') })]);
    expect(sent[0]?.data).toMatchObject({ conclusion: 'failure', title: 'Base changed: test again' });
  });

  it('posts a failure commit status when signed in with a token', async () => {
    const h = harness([{ ...ana, auth: 'token' }]);
    const session = await approvedThenRetargeted(h);
    const preview = await h.service.withdraw.preview(session.id, h.signal);
    expect(preview.record).toMatchObject({ kind: 'status', context: 'QA', state: 'failure' });
    await h.service.withdraw.post({ sessionId: session.id, previewHash: preview.previewHash }, h.signal);
    expect(h.github.posts.at(-1)).toMatchObject({
      kind: 'status',
      sha: sha('a'),
      data: { state: 'failure' },
    });
  });

  it('binds the post to its preview: an unknown hash, a second post or an old preview is refused', async () => {
    const h = harness();
    const session = await approvedThenRetargeted(h);
    await expect(
      h.service.withdraw.post({ sessionId: session.id, previewHash: 'f'.repeat(64) }, h.signal),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'missing' } });
    const preview = await h.service.withdraw.preview(session.id, h.signal);
    await h.service.withdraw.post({ sessionId: session.id, previewHash: preview.previewHash }, h.signal);
    await expect(
      h.service.withdraw.post({ sessionId: session.id, previewHash: preview.previewHash }, h.signal),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
    const again = await h.service.withdraw.preview(session.id, h.signal);
    h.clock.now = new Date(h.clock.now.getTime() + PREVIEW_TTL_MS + 1);
    await expect(
      h.service.withdraw.post({ sessionId: session.id, previewHash: again.previewHash }, h.signal),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'expired' } });
  });

  it('checks again at post time: a push since the preview leaves nothing to withdraw', async () => {
    const h = harness();
    const session = await approvedThenRetargeted(h);
    const preview = await h.service.withdraw.preview(session.id, h.signal);
    pull128(h).headSha = sha('b'); // someone pushed: the approved head isn't the head any more
    await expect(
      h.service.withdraw.post({ sessionId: session.id, previewHash: preview.previewHash }, h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'nothingToWithdraw' } });
  });

  it('has nothing to withdraw without a retarget, or without an Approve on the current head', async () => {
    const h = harness();
    const session = await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' } },
      h.signal,
    );
    pull128(h).baseRef = 'release/1.x';
    await expect(h.service.withdraw.preview(session.id, h.signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'nothingToWithdraw' },
    });
    const h2 = harness();
    const kept = await approvedThenRetargeted(h2);
    pull128(h2).baseRef = 'main';
    await expect(h2.service.withdraw.preview(kept.id, h2.signal)).rejects.toMatchObject({
      data: { reason: 'nothingToWithdraw' },
    });
  });

  it('finds the Approve in an earlier session of the pull request, and names the base it was signed off for', async () => {
    const h = harness();
    const first = await approvedThenRetargeted(h);
    pull128(h).baseRef = 'main';
    // Start over on main: the new session has no sign-off of its own, and the Approve's check still passes.
    const again = await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' }, restart: true },
      h.signal,
    );
    expect(again.id).not.toBe(first.id);
    pull128(h).baseRef = 'release/1.x';
    const preview = await h.service.withdraw.preview(again.id, h.signal);
    expect(preview).toMatchObject({ sha: sha('a'), record: { kind: 'checkRun', conclusion: 'failure' } });
    expect(preview.record.kind === 'checkRun' ? preview.record.summary : '').toContain(
      'signed off for main at ' + sha('a').slice(0, 7),
    );
  });

  it('has nothing to withdraw when the newest check posted was not an Approve', async () => {
    const h = harness();
    const session = await approvedThenRetargeted(h);
    pull128(h).baseRef = 'main';
    h.service.sessions.setStep({ sessionId: session.id, stepId: session.steps[0]!.id, result: 'fail' });
    const changes = await h.service.submit.preview(
      { sessionId: session.id, verdict: 'requestChanges', summary: '' },
      h.signal,
    );
    await h.service.submit.post({ sessionId: session.id, previewHash: changes.previewHash }, h.signal);
    pull128(h).baseRef = 'release/1.x';
    await expect(h.service.withdraw.preview(session.id, h.signal)).rejects.toMatchObject({
      data: { reason: 'nothingToWithdraw' },
    });
  });

  it('withdraws a partial Approve whose check was posted', async () => {
    const h = harness();
    const session = await approvedThenRetargeted(h);
    const [stored] = h.store.reviewSubmissions.list(session.id);
    h.store.reviewSubmissions.update({ ...stored!.submission, state: 'partial', comment: null });
    expect((await h.service.withdraw.preview(session.id, h.signal)).sha).toBe(sha('a'));
  });
});
