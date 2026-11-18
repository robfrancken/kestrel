import { SUMMARY_COMMENT_MARKER, type RepoRef, type Verdict } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { gitlabReview, sha, shop, storefront, writes, type GitLabReview } from './helpers';

// Review Phase 3 plan §3.3.5 (PR 4): signing off a GitLab merge request. Approve approves the tested head, then the
// note (the review's text and the summary together, ending with the check marker), the commit status, and the
// external status check's `passed` when the project has one named like the check. Request changes: the note, a
// `failed` status, the external check's `failed`, and the tester's standing approval withdrawn. Comment only: the note.
// Each call is in the preview and its hash, and Retry the rest posts only what is missing.

let t: GitLabReview;
afterEach(async () => t.h.close());

async function passed(repository: RepoRef, number: number) {
  const session = await t.review.sessions.start(
    { repository, number, checklist: { kind: 'file', id: 'smoke' } },
    t.signal,
  );
  for (const step of session.steps)
    t.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
  return session;
}

const preview = (sessionId: string, verdict: Verdict) =>
  t.review.submit.preview({ sessionId, verdict, summary: 'Checked the refunds.' }, t.signal);

async function signOff(sessionId: string, verdict: Verdict) {
  const shown = await preview(sessionId, verdict);
  const before = writes(t.h).length;
  const posted = await t.review.submit.post({ sessionId, previewHash: shown.previewHash }, t.signal);
  return { shown, posted, calls: writes(t.h).slice(before) };
}

describe('signing off on GitLab', () => {
  it('approves the tested head, then writes the note, the status, and the external check’s answer', async () => {
    t = await gitlabReview();
    const session = await passed(storefront, 12);
    const { shown, posted, calls } = await signOff(session.id, 'approve');

    expect(shown).toMatchObject({
      record: { kind: 'status', context: 'QA', state: 'success' },
      externalCheck: { name: 'QA', status: 'passed' },
      unapprove: false,
    });
    expect(calls).toEqual([
      'POST /projects/7/merge_requests/12/approve',
      'POST /projects/7/merge_requests/12/notes',
      `POST /projects/7/statuses/${sha('a')}`,
      'POST /projects/7/merge_requests/12/status_check_responses',
    ]);
    expect(posted).toMatchObject({
      state: 'posted',
      review: { id: 'approval-12' },
      record: { kind: 'status' },
    });
    const note = t.h.gitlab.requests.find((r) => r.path.endsWith('/notes') && r.method === 'POST')?.body as {
      body: string;
    };
    // GitLab has no review body: the review's text joins the summary, and the marker ends the note.
    expect(note.body.startsWith(SUMMARY_COMMENT_MARKER)).toBe(true);
    expect(note.body).toContain('Checked the refunds.');
    expect(note.body.trimEnd()).toMatch(new RegExp(`head=${sha('a')} -->$`));
    // Each part once: no review body repeating the verdict, the checklist and who tested (security review of #358).
    expect(note.body.split('Tested by @').length - 1).toBe(1);
    expect(note.body.split('**Approved**').length - 1).toBe(1);
  });

  it('answers the project’s external status check named like the check', async () => {
    t = await gitlabReview();
    const session = await passed(shop, 21);
    const { shown, posted, calls } = await signOff(session.id, 'approve');
    expect(shown.externalCheck).toEqual({ name: 'QA', status: 'passed' });
    expect(calls.at(-1)).toBe('POST /projects/8/merge_requests/21/status_check_responses');
    expect(posted.external).toMatchObject({ id: expect.any(String) as string });
  });

  it('requests changes with the note, a failed status, the external check’s failed, and the approval withdrawn', async () => {
    t = await gitlabReview();
    const session = await passed(shop, 21);
    const before = await preview(session.id, 'requestChanges');
    expect(before.unapprove).toBe(false);
    await signOff(session.id, 'approve');

    const { shown, posted, calls } = await signOff(session.id, 'requestChanges');

    expect(shown).toMatchObject({
      record: { kind: 'status', state: 'failure' },
      externalCheck: { name: 'QA', status: 'failed' },
      unapprove: true,
    });
    // The tester's standing approval is in the preview, so its hash differs from the one before the approval.
    expect(shown.previewHash).not.toBe(before.previewHash);
    expect(calls).toEqual([
      expect.stringMatching(/^PUT \/projects\/8\/merge_requests\/21\/notes\/\d+$/),
      `POST /projects/8/statuses/${sha('d')}`,
      'POST /projects/8/merge_requests/21/status_check_responses',
      'POST /projects/8/merge_requests/21/unapprove',
    ]);
    expect(posted).toMatchObject({ state: 'posted', review: null, unapproved: true });
  });

  it('posts only the note for Comment only', async () => {
    t = await gitlabReview();
    const session = await passed(shop, 21);
    const { calls } = await signOff(session.id, 'comment');
    expect(calls).toEqual(['POST /projects/8/merge_requests/21/notes']);
  });

  it('stops at a failed call as partial, and Retry the rest posts only what is missing', async () => {
    t = await gitlabReview();
    const session = await passed(shop, 21);
    t.h.gitlab.respondNext(
      { method: 'POST', path: `/projects/8/statuses/${sha('d')}` },
      { status: 500, body: {} },
    );
    const { posted } = await signOff(session.id, 'approve');
    expect(posted).toMatchObject({
      state: 'partial',
      review: { id: 'approval-21' },
      record: null,
      external: null,
    });

    const before = writes(t.h).length;
    const retried = await t.review.submit.post({ sessionId: session.id, retry: posted.id }, t.signal);
    expect(writes(t.h).slice(before)).toEqual([
      `POST /projects/8/statuses/${sha('d')}`,
      'POST /projects/8/merge_requests/21/status_check_responses',
    ]);
    expect(retried).toMatchObject({ state: 'posted', external: { id: expect.any(String) as string } });
  });
});

describe('withdrawing on GitLab', () => {
  /** The merge request now targets another branch, for the next `times` reads of it. */
  const retargeted = (times: number) => {
    for (let n = 0; n < times; n++)
      t.h.gitlab.respondNext(
        { path: '/projects/8/merge_requests/21' },
        {
          status: 200,
          body: {
            iid: 21,
            title: 'Merge request 21',
            web_url: 'https://gitlab.com/acme/shop/-/merge_requests/21',
            author: { username: 'bob' },
            source_branch: 'feature/21',
            target_branch: 'release',
            sha: sha('d'),
            state: 'opened',
            source_project_id: 8,
            target_project_id: 8,
            updated_at: '2026-10-27T09:00:00.000Z',
            description: '',
          },
        },
      );
  };

  it('previews and posts the failed status, the external check’s failed, and the approval withdrawn', async () => {
    t = await gitlabReview();
    const session = await passed(shop, 21);
    await signOff(session.id, 'approve');
    retargeted(2);
    const shown = await t.review.withdraw.preview(session.id, t.signal);
    expect(shown).toMatchObject({
      record: { kind: 'status', state: 'failure' },
      externalCheck: { name: 'QA', status: 'failed' },
      unapprove: true,
    });
    const before = writes(t.h).length;
    const done = await t.review.withdraw.post(
      { sessionId: session.id, previewHash: shown.previewHash },
      t.signal,
    );
    expect(writes(t.h).slice(before)).toEqual([
      `POST /projects/8/statuses/${sha('d')}`,
      'POST /projects/8/merge_requests/21/status_check_responses',
      'POST /projects/8/merge_requests/21/unapprove',
    ]);
    expect(done).toMatchObject({
      record: { kind: 'status' },
      external: { id: expect.any(String) as string },
      unapproved: true,
    });
  });

  it('says the approval wasn’t withdrawn when that call fails', async () => {
    t = await gitlabReview();
    const session = await passed(shop, 21);
    await signOff(session.id, 'approve');
    retargeted(2);
    const shown = await t.review.withdraw.preview(session.id, t.signal);
    t.h.gitlab.respondNext({ path: '/projects/8/merge_requests/21/unapprove' }, { status: 500, body: {} });
    expect(
      await t.review.withdraw.post({ sessionId: session.id, previewHash: shown.previewHash }, t.signal),
    ).toMatchObject({ unapproved: false });
  });
});
