import { afterEach, describe, expect, it } from 'vitest';

import { gitlabReview, storefront, writes, type GitLabReview } from './helpers';

// Review Phase 3 plan §3.2.3 on GitLab (security review of #369, item 3): a product-mode session that left a QA step
// out signs off with the approval and the note only. No commit status and no external check, so it can't satisfy a
// QA check nobody ran in full.

let t: GitLabReview;
afterEach(async () => t.h.close());

const ROLES_FILE = JSON.stringify({
  version: 1,
  environments: [],
  review: {
    checklists: [
      {
        id: 'smoke',
        name: 'Smoke test',
        default: true,
        steps: [
          { id: 'refunds', title: 'Refund two orders at once', roles: ['qa'] },
          { id: 'copy', title: 'The copy reads well', roles: ['product'] },
        ],
      },
    ],
  },
});

describe('a GitLab session that left steps out', () => {
  it('approves and writes the note, with no status or external check, and warns partialChecklist', async () => {
    t = await gitlabReview();
    t.h.gitlab.respondNext(
      { method: 'GET', path: /\/repository\/files\/.*project\.json$/ },
      {
        status: 200,
        body: {
          file_name: 'project.json',
          encoding: 'base64',
          content: Buffer.from(ROLES_FILE).toString('base64'),
          blob_id: 'roles',
        },
      },
    );
    const session = await t.review.sessions.start(
      { repository: storefront, number: 12, checklist: { kind: 'file', id: 'smoke' }, mode: 'product' },
      t.signal,
    );
    expect(session.steps.map((step) => step.id)).toEqual(['copy']);
    for (const step of session.steps)
      t.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
    const shown = await t.review.submit.preview(
      { sessionId: session.id, verdict: 'approve', summary: 'Looks right.' },
      t.signal,
    );
    expect(shown.record).toEqual({ kind: 'none' });
    expect(shown.externalCheck).toBeNull();
    expect(shown.warnings).toContain('partialChecklist');
    const before = writes(t.h).length;
    await t.review.submit.post({ sessionId: session.id, previewHash: shown.previewHash }, t.signal);
    expect(writes(t.h).slice(before)).toEqual([
      'POST /projects/7/merge_requests/12/approve',
      'POST /projects/7/merge_requests/12/notes',
    ]);
  });
});
