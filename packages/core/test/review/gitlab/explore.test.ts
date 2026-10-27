import { afterEach, describe, expect, it } from 'vitest';

import { gitlabReview, storefront, writes, type GitLabReview } from './helpers';

// Review Phase 3 plan §3.2.1 (PR 9) on GitLab: an exploratory wrap-up is one note on the merge request, nothing else
// (Q8: no approval, status or external check), and a line of it that starts with `/` never runs as a quick action
// (security review of #358).

let t: GitLabReview;
afterEach(async () => t.h.close());

describe('an exploratory wrap-up on GitLab', () => {
  it('writes one note, with quick actions neutralised, and updates it on a second wrap-up', async () => {
    t = await gitlabReview();
    const session = await t.review.sessions.start(
      {
        repository: storefront,
        number: 12,
        checklist: { kind: 'explore', charter: 'Explore checkout', minutes: 30 },
      },
      t.signal,
    );
    t.review.notes.add({ sessionId: session.id, kind: 'bug', text: 'Coupon applied twice' });
    const shown = await t.review.explore.preview(
      { sessionId: session.id, summary: 'Found one bug.\n/merge\n  /approve' },
      t.signal,
    );
    const before = writes(t.h).length;
    await t.review.explore.post({ sessionId: session.id, previewHash: shown.previewHash }, t.signal);
    expect(writes(t.h).slice(before)).toEqual(['POST /projects/7/merge_requests/12/notes']);
    const note = t.h.gitlab.requests.at(-1)?.body as { body: string };
    expect(note.body).toContain('Found one bug.\n\\/merge\n  \\/approve');
    expect(note.body).not.toMatch(/^[ \t]*\/(merge|approve)/m);

    const again = await t.review.explore.preview({ sessionId: session.id, summary: 'Two bugs.' }, t.signal);
    expect(again.comment.mode).toBe('update');
    await t.review.explore.post({ sessionId: session.id, previewHash: again.previewHash }, t.signal);
    expect(writes(t.h).at(-1)).toMatch(/^PUT \/projects\/7\/merge_requests\/12\/notes\/\d+$/);
  });

  it('posts a note’s GitLab references as plain text: labels, milestones, epics, merge requests, SHAs (#369)', async () => {
    t = await gitlabReview();
    const session = await t.review.sessions.start(
      {
        repository: storefront,
        number: 12,
        checklist: { kind: 'explore', charter: 'Explore ~bug', minutes: 30 },
      },
      t.signal,
    );
    t.review.notes.add({ sessionId: session.id, kind: 'bug', text: 'See ~bug %v1 $12 &3 !12 at 3f2a1c0d' });
    const shown = await t.review.explore.preview({ sessionId: session.id, summary: '' }, t.signal);
    await t.review.explore.post({ sessionId: session.id, previewHash: shown.previewHash }, t.signal);
    const note = (t.h.gitlab.requests.at(-1)?.body as { body: string }).body;
    expect(note).toContain('Charter: Explore \\~bug');
    expect(note).toContain('See \\~bug \\%v1 \\$12 &\u200c3 \\!\u200c12 at ');
    // The tested commit in the heading is the core's own; the note's SHA is broken up.
    expect(note.split('\n').find((line) => line.includes('See '))).not.toMatch(/[0-9a-f]{7}/);
  });
});
