import { describe, expect, it } from 'vitest';

import { ana, harness, sha, shop, type Harness } from './fakes';

// Review Phase 3 plan §3.2.3 (PR 9, REVIEW-21): a session keeps the steps for its mode (a step's roles, else its
// checklist's; neither is everyone). A session that left steps out posts the review and the comment but never the
// check (record 'none', warning partialChecklist), so a product manager's Approve can't satisfy a QA check nobody ran;
// a checklist whose steps all match the mode posts its own check as usual.

const ROLES_FILE = JSON.stringify({
  version: 1,
  environments: [{ key: 'local', name: 'Local', tag: 'local' }],
  review: {
    checklists: [
      {
        id: 'smoke',
        name: 'Smoke test',
        default: true,
        steps: [
          { id: 'sign-in', title: 'Sign in' },
          { id: 'refunds', title: 'Refund two orders at once', roles: ['qa'] },
          { id: 'copy', title: 'The copy reads well', roles: ['product', 'design'] },
        ],
      },
      {
        id: 'design',
        name: 'Design review',
        check: 'Design',
        roles: ['design'],
        steps: ['Dark mode reads well', 'Spacing matches the mock-up'],
      },
    ],
  },
});

function withRoles(h: Harness): Harness {
  h.github.files.set('main', ROLES_FILE);
  return h;
}

async function signOff(h: Harness, checklist: 'smoke' | 'design', mode?: 'qa' | 'design' | 'product') {
  const session = await h.service.sessions.start(
    {
      repository: shop,
      number: 128,
      checklist: { kind: 'file', id: checklist },
      pullSteps: false,
      ...(mode === undefined ? {} : { mode }),
    },
    h.signal,
  );
  for (const step of session.steps)
    h.service.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
  return {
    session,
    preview: await h.service.submit.preview(
      { sessionId: session.id, verdict: 'approve', summary: '' },
      h.signal,
    ),
  };
}

describe('a session’s mode', () => {
  it('keeps the steps for its mode: their own roles, else the checklist’s, and none is everyone', async () => {
    const h = withRoles(harness());
    const product = await h.service.sessions.start(
      {
        repository: shop,
        number: 128,
        checklist: { kind: 'file', id: 'smoke' },
        mode: 'product',
        pullSteps: false,
      },
      h.signal,
    );
    expect(product.mode).toBe('product');
    expect(product.steps.map((step) => [step.id, step.roles])).toEqual([
      ['sign-in', []],
      ['copy', ['product', 'design']],
    ]);
  });

  it('defaults to the setting review.mode', async () => {
    const h = withRoles(harness());
    h.store.settings.set('review.mode', 'design');
    const session = await h.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'file', id: 'smoke' }, pullSteps: false },
      h.signal,
    );
    expect(session.mode).toBe('design');
    expect(session.steps.map((step) => step.id)).toEqual(['sign-in', 'copy']);
  });

  it('keeps its mode on Update, reading the checklist again for it', async () => {
    const h = withRoles(harness());
    const session = await h.service.sessions.start(
      {
        repository: shop,
        number: 128,
        checklist: { kind: 'file', id: 'smoke' },
        mode: 'product',
        pullSteps: false,
      },
      h.signal,
    );
    h.github.pullRequests[0]!.headSha = sha('b');
    const next = await h.service.sessions.updateHead(session.id, h.signal);
    expect(next.mode).toBe('product');
    expect(next.steps.map((step) => step.id)).toEqual(['sign-in', 'copy']);
  });
});

describe('signing off a session that left steps out', () => {
  it('posts no check run, warns partialChecklist, and says the mode in the posted text', async () => {
    const h = withRoles(harness());
    const { preview } = await signOff(h, 'smoke', 'product');
    expect(preview.record).toEqual({ kind: 'none' });
    expect(preview.warnings).toContain('partialChecklist');
    expect(preview.review.body).toContain('Tested in product mode');
    expect(preview.comment.body).toContain('Tested in product mode');
    expect(preview.comment.body).toContain('1 step for QA wasn’t in this session, so no QA check is posted');
  });

  it('posts no commit status either, with a token', async () => {
    const h = withRoles(harness([{ ...ana, auth: 'token' }]));
    const { session, preview } = await signOff(h, 'smoke', 'design');
    expect(preview.record).toEqual({ kind: 'none' });
    await h.service.submit.post({ sessionId: session.id, previewHash: preview.previewHash }, h.signal);
    expect(h.github.posts.map((post) => post.kind)).toEqual(['review', 'comment']);
  });

  it('posts the check of a checklist whose steps all match the mode', async () => {
    const h = withRoles(harness());
    const { preview } = await signOff(h, 'design', 'design');
    expect(preview.record).toMatchObject({ kind: 'checkRun', name: 'Design' });
    expect(preview.warnings).not.toContain('partialChecklist');
    expect(preview.comment.body).toContain('Tested in design mode');
  });

  // Coordinator's decision on the security review of #369: only the steps for the check's role count.
  it('posts the QA check of a QA session once every QA step is done, product steps left out or not', async () => {
    const h = withRoles(harness());
    const { session, preview } = await signOff(h, 'smoke', 'qa');
    expect(session.steps.map((step) => step.id)).toEqual(['sign-in', 'refunds']);
    expect(preview.record).toMatchObject({ kind: 'checkRun', name: 'QA' });
    expect(preview.warnings).not.toContain('partialChecklist');
    expect(preview.comment.body).not.toMatch(/weren’t in this session|wasn’t in this session/);
  });

  it('posts no Design check from a QA session that left the Design checklist’s steps out: the check’s role is its own', async () => {
    const h = withRoles(harness());
    const { preview } = await signOff(h, 'design', 'qa');
    expect(preview.record).toEqual({ kind: 'none' });
    expect(preview.warnings).toContain('partialChecklist');
    expect(preview.comment.body).toContain(
      '2 steps for Design weren’t in this session, so no Design check is posted',
    );
  });

  it('posts the check as before in QA mode when no step was left out', async () => {
    const h = harness();
    const { preview } = await signOff(h, 'smoke');
    expect(preview.record).toMatchObject({ kind: 'checkRun', name: 'QA' });
    expect(preview.warnings).not.toContain('partialChecklist');
    expect(preview.comment.body).not.toMatch(/Tested in \w+ mode/);
  });
});
