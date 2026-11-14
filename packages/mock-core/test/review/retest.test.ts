import { afterEach, describe, expect, it } from 'vitest';

import { docs, reviewScenario, sessionOf, sha, shop } from './helpers';

// Review Phase 2 plan §3.1 and §3.2 in the mock: #131 was approved at 5c4d3e2 and has two new commits touching the
// refunds step's paths; acme/docs' #12 was approved against release and then retargeted to main.

let close: (() => void) | null = null;
afterEach(() => close?.());

function start() {
  const ctx = reviewScenario();
  close = ctx.close;
  return ctx.core;
}

describe('re-testing on new commits', () => {
  it('compares the tested commit with the head and names the step whose paths changed', async () => {
    const core = start();
    const vat = await sessionOf(core, 131);
    expect(await core.review.sessions.compare({ sessionId: vat.id })).toEqual({
      testedSha: sha('5c4d3e2'),
      headSha: sha('9b8e7d1'),
      status: 'ahead',
      aheadBy: 2,
      files: ['app/Refunds/Totals.php', 'app/Tax/Vat.php'],
      truncated: false,
      baseChanged: false,
      retest: ['refunds'],
    });
  });

  it('updates to the head: carries untouched results, re-tests the rest, and moves the screenshots', async () => {
    const core = start();
    const vat = await sessionOf(core, 131);
    const updated = await core.review.sessions.updateHead({ sessionId: vat.id });
    expect(updated.testedSha).toBe(sha('9b8e7d1'));
    expect(updated.updatedFrom).toEqual({ sessionId: vat.id, sha: sha('5c4d3e2'), comparison: 'ahead' });
    const refunds = updated.steps.find((step) => step.id === 'refunds')!;
    expect(refunds).toMatchObject({
      retest: true,
      result: null,
      previous: { sha: sha('5c4d3e2'), result: 'pass' },
      evidence: 2,
    });
    const carried = updated.steps.filter((step) => step.id !== 'refunds');
    expect(carried.every((step) => step.result === 'pass' && !step.retest && step.previous !== null)).toBe(
      true,
    );
    expect((await core.review.sessions.get({ sessionId: vat.id })).state).toBe('superseded');
    expect(await core.review.evidence.list({ sessionId: updated.id })).toHaveLength(2);
    await expect(core.review.sessions.updateHead({ sessionId: updated.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'headUnchanged' },
    });
    const preview = await core.review.submit.preview({
      sessionId: updated.id,
      verdict: 'comment',
      summary: '',
    });
    expect(preview.warnings).toContain('carriedSteps');
    expect(preview.record.kind === 'checkRun' ? preview.record.summary : '').toContain(
      '(carried from 5c4d3e2)',
    );
  });
});

describe('base changes', () => {
  it('blocks Approve after a retarget, and re-tests every step on Update', async () => {
    const core = start();
    const guide = await sessionOf(core, 12);
    expect(guide).toMatchObject({ baseRef: 'release', currentBaseRef: 'main' });
    await expect(
      core.review.submit.preview({ sessionId: guide.id, verdict: 'approve', summary: '' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'baseChanged' } });
    const comparison = await core.review.sessions.compare({ sessionId: guide.id });
    expect(comparison).toMatchObject({ status: 'identical', baseChanged: true });
    expect(comparison.retest).toEqual(guide.steps.map((step) => step.id));
    const updated = await core.review.sessions.updateHead({ sessionId: guide.id });
    expect(updated).toMatchObject({ baseRef: 'main', currentBaseRef: 'main' });
    expect(updated.steps.every((step) => step.retest && step.result === null)).toBe(true);
  });

  it('withdraws the QA check with one previewed failure record, and only once', async () => {
    const core = start();
    const guide = await sessionOf(core, 12);
    const preview = await core.review.withdraw.preview({ sessionId: guide.id });
    expect(preview).toMatchObject({
      sha: sha('12ab34c'),
      record: { kind: 'checkRun', name: 'QA', conclusion: 'failure', title: 'Base changed: test again' },
    });
    await expect(
      core.review.withdraw.post({ sessionId: guide.id, previewHash: 'f'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
    expect(
      await core.review.withdraw.post({ sessionId: guide.id, previewHash: preview.previewHash }),
    ).toMatchObject({ record: { kind: 'checkRun' } });
    await expect(
      core.review.withdraw.post({ sessionId: guide.id, previewHash: preview.previewHash }),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
    // The gate now reads the withdrawal as the newest record on the head.
    expect(await core.review.approvals.forCommit({ repository: docs, sha: sha('12ab34c') })).toMatchObject({
      state: 'changesRequested',
    });
  });

  it('has nothing to withdraw on a pull request that kept its base', async () => {
    const core = start();
    const vat = await sessionOf(core, 131);
    await expect(core.review.withdraw.preview({ sessionId: vat.id })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'nothingToWithdraw' },
    });
  });
});

describe("the pull request's checkboxes", () => {
  it('become steps after the checklist, skipping the template comment, unless pullSteps is false', async () => {
    const core = start();
    const detail = await core.review.pulls.get({ repository: shop, number: 134 });
    expect(detail.checkboxes).toEqual([
      'Out-of-stock products say Back soon',
      'The badge reads well on a phone',
    ]);
    const session = await core.review.sessions.start({
      repository: shop,
      number: 134,
      checklist: { kind: 'builtIn' },
    });
    const fromPull = session.steps.filter((step) => step.fromPullRequest);
    expect(fromPull.map((step) => step.id)).toEqual([
      'pr-out-of-stock-products-say-back-soon',
      'pr-the-badge-reads-well-on-a-phone',
    ]);
    expect(fromPull.every((step) => step.result === null)).toBe(true);
    const plain = await core.review.sessions.start({
      repository: shop,
      number: 134,
      checklist: { kind: 'builtIn' },
      restart: true,
      pullSteps: false,
    });
    expect(plain.steps.some((step) => step.fromPullRequest)).toBe(false);
  });
});

describe('the base marker', () => {
  it("ends a check run's summary as the core writes it: the head unquoted", async () => {
    const core = start();
    const session = await core.review.sessions.start({
      repository: shop,
      number: 134,
      checklist: { kind: 'builtIn' },
    });
    const preview = await core.review.submit.preview({
      sessionId: session.id,
      verdict: 'comment',
      summary: '',
    });
    const summary = preview.record.kind === 'checkRun' ? preview.record.summary : '';
    expect(summary.split('\n').at(-1)).toBe(
      `<!-- suite:review-check v1 base="release/1.x" head=${session.testedSha} -->`,
    );
  });
});
