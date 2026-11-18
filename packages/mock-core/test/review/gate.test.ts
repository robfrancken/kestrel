import { afterEach, describe, expect, it } from 'vitest';

import { repo } from '#mock-core/applets/review/github';
import { setup } from '../helpers';
import { docs, reviewScenario, sha, shop } from './helpers';

// Review Phase 2 plan §3.5, §3.7 and §3.8 in the mock: preflight, the gate's states, and Home's list.

let close: (() => void) | null = null;
afterEach(() => close?.());

function start() {
  const ctx = reviewScenario();
  close = ctx.close;
  return ctx.core;
}

describe('preflight', () => {
  it("says acme/shop's main requires nothing, and shows its admin the recommended rules", async () => {
    const core = start();
    const found = await core.review.preflight({ repository: shop, number: 128 });
    expect(found).toMatchObject({ canPush: true, admin: true, mine: false, check: 'QA' });
    expect(found.warnings).toEqual(['advisoryOnly', 'reviewsNotRequired']);
    expect(JSON.parse(found.recommendedRuleset!)).toMatchObject({ target: 'branch', enforcement: 'active' });
    expect(found.branch).toMatchObject({ name: 'main', protected: false, requiredChecks: [] });
  });

  it('warns about write access, your own pull request, a pinned check in token mode and another check', async () => {
    const core = start();
    const guide = await core.review.preflight({ repository: docs, number: 12 });
    expect(guide.warnings).toEqual(['noWriteAccess']);
    expect(guide.recommendedRuleset).toBeNull();
    expect(guide.branch).toMatchObject({ protected: true, reviewsRequired: 1, dismissStale: true });
    expect(
      (await core.review.preflight({ repository: docs, number: 12, check: 'Design' })).warnings,
    ).toContain('checkNameDiffers');
    const own = await core.review.preflight({ repository: shop, number: 134 });
    expect(own.warnings).toContain('ownPullRequest');
    // release/1.x's rules are hidden: nothing is claimed about them.
    expect(own.branch).toMatchObject({ name: 'release/1.x', protected: null, requiredChecks: null });
  });
});

describe('the gate', () => {
  it('answers each state for the scenario’s commits', async () => {
    const core = start();
    const state = async (sha: string) => {
      const found = await core.review.approvals.forCommit({ repository: shop, sha });
      return [found.state, found.reason];
    };
    expect(await state(sha('e1e2e3f'))).toEqual(['approved', null]);
    expect(await state(sha('7e7e7e0'))).toEqual(['stale', 'intermediateCommit']);
    expect(await state(sha('9b8e7d1'))).toEqual(['stale', 'headMoved']);
    // Another App's QA check on #128 counts for nothing (review focus 5).
    expect(await state(sha('3f2a1c0'))).toEqual(['pending', null]);
    expect(await state(sha('d0d1d2d'))).toEqual(['none', null]);
    expect((await core.review.approvals.forCommit({ repository: docs, sha: sha('12ab34c') })).reason).toBe(
      'baseChanged',
    );
  });

  it('approves a success that records no base only with a token, not an App sign-in (#295)', async () => {
    const { mock, core, close: stop } = setup({ scenario: 'review' });
    close = stop;
    for (const record of repo(mock.state, shop).records ?? []) record.base = null;
    expect(await core.review.approvals.forCommit({ repository: shop, sha: sha('e1e2e3f') })).toMatchObject({
      state: 'stale',
      reason: 'baseChanged',
    });
    await core.accounts.addToken({ kind: 'github', token: 'ghp_mock' });
    repo(mock.state, shop).records!.push({
      sha: sha('7e7e7e1'),
      kind: 'status',
      name: 'QA',
      conclusion: 'success',
      base: null,
      thisApp: true,
      ageMinutes: 10,
    });
    expect(await core.review.approvals.forCommit({ repository: shop, sha: sha('e1e2e3f') })).toMatchObject({
      state: 'approved',
    });
  });

  it('names the approver and the pull request, and resolves a branch to its head', async () => {
    const core = start();
    const found = await core.review.approvals.forCommit({ repository: shop, branch: 'main' });
    expect(found).toMatchObject({
      sha: sha('e1e2e3f'),
      state: 'approved',
      pull: { number: 120, state: 'merged', mergeSha: sha('e1e2e3f'), baseRef: 'main' },
      record: { kind: 'checkRun', conclusion: 'success', base: 'main' },
      approvedBy: { login: 'ana' },
    });
    expect(found.summary).toBe('QA: approved by @ana on 7e7e7e1 (#120, base main)');
  });

  it("approves #128's head once someone signs it off in the mock", async () => {
    const core = start();
    const session = await core.review.sessions.start({
      repository: shop,
      number: 128,
      checklist: { kind: 'file', id: 'smoke' },
    });
    for (const step of session.steps)
      await core.review.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
    const preview = await core.review.submit.preview({
      sessionId: session.id,
      verdict: 'approve',
      summary: '',
    });
    await core.review.submit.post({ sessionId: session.id, previewHash: preview.previewHash });
    // ana is #128's reviewer, not its author (ana-dev), so her review counts.
    expect(await core.review.approvals.forCommit({ repository: shop, sha: sha('3f2a1c0') })).toMatchObject({
      state: 'approved',
      approvedBy: { login: 'ana' },
    });
  });
});

describe("Home's pull requests to test", () => {
  it('lists new commits and a new base first, then review requests, each pull request once', async () => {
    const core = start();
    const { items, truncated, unreachable } = await core.review.pulls.toTest();
    expect(items.map((item) => [item.repository.name, item.number, item.reason])).toEqual([
      ['shop', 131, 'newCommits'],
      ['docs', 12, 'baseChanged'],
      ['shop', 128, 'requested'],
      // Review Phase 3 plan §6.7: the exploratory session on gitlab.com's storefront !14 is still being tested.
      ['storefront', 14, 'testing'],
    ]);
    expect([truncated, unreachable]).toEqual([false, []]);
  });
});
