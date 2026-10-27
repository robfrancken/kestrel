import { afterEach, describe, expect, it } from 'vitest';

import { gitlabReview, shop, storefront, type GitLabReview } from './helpers';

// Review Phase 3 plan §3.3.5 (PR 4): GitLab's preflight. A project that keeps approvals after new commits
// (reset_approvals_on_push off) is warned of (approvalsKept); a Reporter can't push (noWriteAccess); the user's own
// merge request is theirs (ownPullRequest). GitHub's App and ruleset advice never appears.

let t: GitLabReview;
afterEach(async () => t.h.close());

describe('preflight on GitLab', () => {
  it('warns when the project keeps approvals after new commits', async () => {
    t = await gitlabReview();
    expect((await t.review.preflight({ repository: shop, number: 21 }, t.signal)).warnings).toContain(
      'approvalsKept',
    );
    const kept = await t.review.preflight({ repository: storefront, number: 12 }, t.signal);
    expect(kept.warnings).not.toContain('approvalsKept');
    expect(kept).toMatchObject({ recommendedRuleset: null });
  });

  it('says a Reporter can’t push, and that the user’s own merge request is theirs', async () => {
    t = await gitlabReview('glpat-rita');
    expect((await t.review.preflight({ repository: storefront, number: 12 }, t.signal)).warnings).toContain(
      'noWriteAccess',
    );
    await t.h.close();
    t = await gitlabReview();
    expect((await t.review.preflight({ repository: storefront, number: 15 }, t.signal)).warnings).toContain(
      'ownPullRequest',
    );
  });
});
