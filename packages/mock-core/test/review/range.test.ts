import { afterEach, describe, expect, it } from 'vitest';

import { reviewScenario, sha, shop } from './helpers';

// Review Phase 3 plan §3.4 and §6.7 in the mock: the gate across the pull requests merged since the live commit.

let close: (() => void) | null = null;
afterEach(() => close?.());

function start() {
  const ctx = reviewScenario();
  close = ctx.close;
  return ctx.core;
}

const since = sha('c0c0c0c');

describe('the gate across a range', () => {
  it('approves a range whose every pull request is approved', async () => {
    const status = await start().review.approvals.forCommit({ repository: shop, sha: sha('e1e2e3f'), since });
    expect(status).toMatchObject({ state: 'approved', reason: null });
    expect(status.range).toMatchObject({ since, unreviewed: 0, pulls: [{ number: 120, state: 'approved' }] });
  });

  it('holds a range with a direct push back as pending', async () => {
    const status = await start().review.approvals.forCommit({ repository: shop, sha: sha('d0d1d2d'), since });
    expect(status).toMatchObject({ state: 'pending', reason: 'unreviewedCommits' });
    expect(status.range?.unreviewed).toBe(1);
  });

  it('names the pull request that holds the range back', async () => {
    const status = await start().review.approvals.forCommit({ repository: shop, sha: sha('f0f1f2f'), since });
    expect(status.state).toBe('pending');
    expect(status.range?.pulls.map((p) => [p.number, p.state])).toEqual([
      [120, 'approved'],
      [128, 'pending'],
    ]);
    expect(status.summary).toMatch(/2 pull requests since c0c0c0c: 1 approved, #128 pending/);
  });

  it('answers rangeUnknown when what is live is unknown (since: null)', async () => {
    expect(
      await start().review.approvals.forCommit({ repository: shop, sha: sha('e1e2e3f'), since: null }),
    ).toMatchObject({ state: 'unknown', reason: 'rangeUnknown', range: null });
  });

  it("answers unknown when it can't walk the range, and answers as before without one", async () => {
    const core = start();
    expect(
      await core.review.approvals.forCommit({ repository: shop, sha: sha('e1e2e3f'), since: sha('9999999') }),
    ).toMatchObject({ state: 'unknown', reason: 'rangeTooLarge', range: null });
    expect(await core.review.approvals.forCommit({ repository: shop, sha: sha('e1e2e3f') })).toMatchObject({
      state: 'approved',
      range: null,
    });
  });
});
