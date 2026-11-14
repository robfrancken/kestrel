import { afterEach, describe, expect, it } from 'vitest';

import { approvedMarker, checkMarker } from '#core/applets/review/markdown';
import { as, gitlabReview, sha, shop, storefront, type GitLabReview } from './helpers';

// Review Phase 3 plan §3.3.5 (PR 4): the gate on GitLab. !16 merged into main as commit C, from head E. The record is
// the newest commit status named like the check on E; an approver counts when they aren't the author or a bot, have
// Developer access or more, and their own newest marked note names E (GitLab's approvals carry no commit).

let t: GitLabReview;
afterEach(async () => t.h.close());

const C = sha('c');
const E = sha('e');

async function signedOff() {
  await as(t.h, 'ana', 'POST', `/projects/7/statuses/${E}`, {
    state: 'success',
    name: 'QA',
    description: '1 of 1 passed · base main',
  });
}

const approve = (user: string) => as(t.h, user, 'POST', '/projects/7/merge_requests/16/approve', { sha: E });
/** A sign-off note as Approve writes it: the approved head's marker, then the check's. */
const note = (user: string, head: string) =>
  as(t.h, user, 'POST', '/projects/7/merge_requests/16/notes', {
    body: `Tested.\n${approvedMarker(head)}\n${checkMarker('main', head)}`,
  });
const gate = () => t.review.approvals.forCommit({ repository: storefront, sha: C }, t.signal);

describe('the gate on GitLab', () => {
  it('approves a merge commit whose merge request was signed off, and approved by a Developer on its head', async () => {
    t = await gitlabReview();
    await signedOff();
    await approve('ana');
    await note('ana', E);
    expect(await gate()).toMatchObject({
      state: 'approved',
      pull: { number: 16, state: 'merged', headSha: E, mergeSha: C },
      record: { kind: 'status', name: 'QA', conclusion: 'success', sha: E, base: 'main' },
      approvedBy: { login: 'ana' },
    });
  });

  it('counts no approval from a Reporter, a bot, the author, or for an older head', async () => {
    t = await gitlabReview();
    await signedOff();
    await approve('rita');
    await note('rita', E);
    await approve('glbot-deploy');
    // GitLab says nothing of a bot in approvals or members: the user's own record does.
    await note('glbot-deploy', E);
    await approve('bob');
    await note('bob', E);
    expect(await gate()).toMatchObject({ state: 'pending', reason: 'noApproval' });

    await approve('ana');
    await note('ana', sha('f'));
    expect(await gate()).toMatchObject({ state: 'pending', reason: 'noApproval' });
  });

  it('finds a squash commit’s merge request, and a fast-forward’s by its head', async () => {
    t = await gitlabReview();
    const merged = (patch: Record<string, unknown>) => ({
      iid: 16,
      title: 'Merge request 16',
      web_url: 'https://gitlab.com/acme/web/storefront/-/merge_requests/16',
      author: { username: 'bob' },
      source_branch: 'feature/16',
      target_branch: 'main',
      sha: E,
      state: 'merged',
      source_project_id: 7,
      target_project_id: 7,
      updated_at: '2026-10-27T09:00:00.000Z',
      merge_commit_sha: null,
      squash_commit_sha: null,
      ...patch,
    });
    const squash = sha('5');
    t.h.gitlab.respondNext(
      { path: `/projects/7/repository/commits/${squash}/merge_requests` },
      { status: 200, body: [merged({ squash_commit_sha: squash })] },
    );
    expect(
      await t.review.approvals.forCommit({ repository: storefront, sha: squash }, t.signal),
    ).toMatchObject({ pull: { number: 16, mergeSha: squash } });

    t.h.gitlab.respondNext(
      { path: `/projects/7/repository/commits/${E}/merge_requests` },
      { status: 200, body: [merged({})] },
    );
    const fastForward = await t.review.approvals.forCommit({ repository: storefront, sha: E }, t.signal);
    expect(fastForward.pull).toMatchObject({ number: 16, headSha: E, mergeSha: null });
    expect(fastForward.reason).not.toBe('intermediateCommit');
  });

  it('never counts a kept approval on a head nobody approved: Comment only carries the old head (#358 B1)', async () => {
    t = await gitlabReview();
    const F = sha('f');
    const start = async () => {
      const session = await t.review.sessions.start(
        { repository: shop, number: 21, checklist: { kind: 'file', id: 'smoke' }, restart: true },
        t.signal,
      );
      for (const step of session.steps)
        t.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
      return session;
    };
    const signOff = async (sessionId: string, verdict: 'approve' | 'comment') => {
      const shown = await t.review.submit.preview({ sessionId, verdict, summary: '' }, t.signal);
      return t.review.submit.post({ sessionId, previewHash: shown.previewHash }, t.signal);
    };
    // ana approves !21 at D; a push moves its head to F (acme/shop keeps approvals); ana comments on F; bob, the
    // author, sets QA success on F.
    await signOff((await start()).id, 'approve');
    t.h.gitlab.push(8, 21, F);
    await signOff((await start()).id, 'comment');
    await as(t.h, 'bob', 'POST', `/projects/8/statuses/${F}`, {
      state: 'success',
      name: 'QA',
      description: 'ok · base main',
    });

    const answer = await t.review.approvals.forCommit({ repository: shop, sha: F }, t.signal);
    expect(answer.state).not.toBe('approved');
    expect(answer.approvedBy).toBeNull();
  });

  it('counts no approval whose Request changes failed to withdraw it', async () => {
    t = await gitlabReview();
    const D = sha('d');
    const session = await t.review.sessions.start(
      { repository: shop, number: 21, checklist: { kind: 'file', id: 'smoke' } },
      t.signal,
    );
    for (const step of session.steps)
      t.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
    const signOff = async (verdict: 'approve' | 'requestChanges') => {
      const shown = await t.review.submit.preview({ sessionId: session.id, verdict, summary: '' }, t.signal);
      return t.review.submit.post({ sessionId: session.id, previewHash: shown.previewHash }, t.signal);
    };
    await signOff('approve');
    t.h.gitlab.respondNext({ path: '/projects/8/merge_requests/21/unapprove' }, { status: 500, body: {} });
    expect(await signOff('requestChanges')).toMatchObject({ state: 'partial', unapproved: false });
    await as(t.h, 'bob', 'POST', `/projects/8/statuses/${D}`, {
      state: 'success',
      name: 'QA',
      description: 'ok · base main',
    });

    expect((await t.review.approvals.forCommit({ repository: shop, sha: D }, t.signal)).state).not.toBe(
      'approved',
    );
  });
});
