import { afterEach, describe, expect, it } from 'vitest';

import { reviewScenario, sessionOf, shop } from './helpers';

// Review Phase 3 plan §3.2 and §6.7 in the mock: the seeded exploratory session, its timer, notes and wrap-up; and
// the modes a session keeps its steps for.

let close: (() => void) | null = null;
afterEach(() => close?.());

function start() {
  const ctx = reviewScenario();
  close = ctx.close;
  return ctx.core;
}

describe('exploratory sessions in the mock', () => {
  it('seeds the storefront with a charter, a paused timer and four notes', async () => {
    const core = start();
    const session = await sessionOf(core, 14);
    expect(session.checklist.kind).toBe('explore');
    expect(session.explore).toMatchObject({ minutes: 45, runningSince: null, elapsedMs: 12 * 60_000 });
    expect(session.steps.map((s) => s.id)).toEqual(['charter']);
    expect((await core.review.notes.list({ sessionId: session.id })).map((n) => n.kind)).toEqual([
      'bug',
      'bug',
      'question',
      'idea',
    ]);
  });

  it('runs and pauses the timer, and takes notes at the time they were taken', async () => {
    const core = start();
    const session = await sessionOf(core, 14);
    expect(
      (await core.review.explore.timer({ sessionId: session.id, action: 'start' })).runningSince,
    ).not.toBeNull();
    const note = await core.review.notes.add({
      sessionId: session.id,
      kind: 'note',
      text: 'Checked on Safari',
    });
    expect(note.elapsedMs).toBeGreaterThanOrEqual(12 * 60_000);
    expect(
      (await core.review.explore.timer({ sessionId: session.id, action: 'pause' })).runningSince,
    ).toBeNull();
  });

  it('wraps up with one comment, posted exactly as previewed, and never a sign-off', async () => {
    const core = start();
    const session = await sessionOf(core, 14);
    await expect(
      core.review.submit.preview({ sessionId: session.id, verdict: 'comment', summary: '' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'exploratory' } });
    const preview = await core.review.explore.preview({
      sessionId: session.id,
      summary: 'Two bugs in discounts.',
    });
    expect(preview.comment.mode).toBe('create');
    expect(preview.comment.body).toContain('**Bugs**');
    await expect(
      core.review.explore.post({ sessionId: session.id, previewHash: 'f'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
    const posted = await core.review.explore.post({
      sessionId: session.id,
      previewHash: preview.previewHash,
    });
    expect(posted.comment.url).toContain('/-/merge_requests/14#note_');
    expect((await core.review.sessions.get({ sessionId: session.id })).submissions).toEqual([]);
    const again = await core.review.explore.preview({ sessionId: session.id, summary: 'Updated.' });
    expect(again.comment.mode).toBe('update');
  });

  it('refuses notes and a timer on a checklist session', async () => {
    const core = start();
    const vat = await sessionOf(core, 131);
    await expect(core.review.explore.timer({ sessionId: vat.id, action: 'start' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notExploratory' },
    });
  });
});

describe('modes in the mock', () => {
  it('keeps the steps for the mode, and posts no check when it left steps out', async () => {
    const core = start();
    const session = await core.review.sessions.start({
      repository: shop,
      number: 128,
      checklist: { kind: 'adhoc', name: 'Launch', steps: ['Pricing reads clearly'] },
      mode: 'product',
    });
    expect(session.mode).toBe('product');
    for (const step of session.steps)
      await core.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
    const preview = await core.review.submit.preview({
      sessionId: session.id,
      verdict: 'approve',
      summary: '',
    });
    expect(preview.warnings).not.toContain('partialChecklist');
  });

  it("leaves out the file checklist's QA-only step in product mode, and then posts no check", async () => {
    const core = start();
    const session = await core.review.sessions.start({
      repository: shop,
      number: 128,
      checklist: { kind: 'file', id: 'smoke' },
      mode: 'product',
      pullSteps: false,
    });
    expect(session.steps.map((s) => s.title)).not.toContain('Partial refunds keep the order open');
    for (const step of session.steps)
      await core.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
    const preview = await core.review.submit.preview({
      sessionId: session.id,
      verdict: 'approve',
      summary: '',
    });
    expect(preview.warnings).toContain('partialChecklist');
    expect(preview.record).toEqual({ kind: 'none' });
  });
});
