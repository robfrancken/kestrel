import { PullPreflightSchema, RECOMMENDED_RULESET_MAX, suiteError } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { RawBranch, RawBranchRules } from '../github/api';
import { PREFLIGHT_CACHE_MS } from '../preflight';
import { ana, harness, sha, shop, type Harness } from './fakes';

// Review Phase 2 plan §3.5 (REVIEW-13): what the tester should know before testing, read when a pull request opens.
// Branch rules come from rulesets and from classic protection; a part that can't be read stays unknown, and nothing
// is claimed from it. Preflight only reads: it never blocks testing and never writes rules to GitHub.

const QA_FROM_APP = { context: 'QA', app: true };

const rulesets = (patch: Partial<RawBranchRules> = {}): RawBranchRules => ({
  reviewsRequired: 1,
  dismissStale: true,
  checks: [QA_FROM_APP],
  skippedChecks: 0,
  ...patch,
});

const classic = (patch: Partial<RawBranch> = {}): RawBranch => ({
  sha: sha('a'),
  protected: true,
  checks: [QA_FROM_APP],
  skippedChecks: 0,
  ...patch,
});

/** main's rules: rulesets (null when none apply) and classic protection. */
function rules(
  h: Harness,
  found: { rulesets?: RawBranchRules | null; classic?: RawBranch },
  branch = 'main',
) {
  h.github.branchRulesOf.set(branch, found.rulesets === undefined ? rulesets() : found.rulesets);
  h.github.branches.set(branch, found.classic ?? classic());
}

async function preflight(h: Harness, number = 128, check?: string) {
  const found = await h.service.preflight(
    { repository: shop, number, ...(check === undefined ? {} : { check }) },
    h.signal,
  );
  expect(PullPreflightSchema.safeParse(found).success).toBe(true);
  return found;
}

const token = { ...ana, id: 'acc-token', auth: 'token' as const };
const forbidden = () =>
  suiteError('REMOTE_FORBIDDEN', 'Resource not accessible', { data: { reason: 'permission' } });

describe('review.preflight', () => {
  it('warns of nothing when main requires QA from the App and a review, and describes the rules', async () => {
    const h = harness();
    rules(h, {});
    expect(await preflight(h)).toEqual({
      canPush: true,
      admin: false,
      mine: false,
      auth: 'app',
      check: 'QA',
      warnings: [],
      installUrl: null,
      recommendedRuleset: null,
      branch: {
        name: 'main',
        protected: true,
        requiredChecks: [QA_FROM_APP],
        reviewsRequired: 1,
        dismissStale: true,
        rulesUrl: 'https://github.com/acme/shop/settings/rules',
      },
    });
  });

  it("warns that an approval won't count without write access, and on the tester's own pull request", async () => {
    const h = harness();
    rules(h, {});
    rules(h, {}, 'release/1.x');
    h.github.canPush = false;
    expect((await preflight(h)).warnings).toEqual(['noWriteAccess']);
    h.github.canPush = null;
    expect((await preflight(h)).warnings).toEqual([]);
    // #134 is ana's own (its base is release/1.x).
    const own = await preflight(h, 134);
    expect(own).toMatchObject({ mine: true, branch: { name: 'release/1.x' } });
    expect(own.warnings).toEqual(['ownPullRequest']);
  });

  it('calls a sign-off a record only when both sources say nothing is required, and says no review is', async () => {
    const h = harness();
    rules(h, { rulesets: null, classic: classic({ protected: false, checks: [] }) });
    const found = await preflight(h);
    expect(found.warnings).toEqual(['advisoryOnly', 'reviewsNotRequired']);
    expect(found.branch).toMatchObject({ protected: false, requiredChecks: [], reviewsRequired: null });
  });

  it('reads rulesets only when classic protection is hidden, and claims nothing from what it lacks', async () => {
    const h = harness();
    rules(h, { rulesets: null, classic: classic({ protected: null, checks: null }) });
    const found = await preflight(h);
    expect(found.warnings).toEqual([]);
    expect(found.branch).toMatchObject({ protected: null, requiredChecks: [], reviewsRequired: null });
    rules(h, { rulesets: rulesets({ checks: [] }), classic: classic({ protected: null, checks: null }) });
    h.clock.now = new Date(h.clock.now.getTime() + PREFLIGHT_CACHE_MS);
    expect((await preflight(h)).branch).toMatchObject({ reviewsRequired: 1, dismissStale: true });
  });

  it('reads classic protection only when the rulesets are refused (403), leaving them unknown', async () => {
    const h = harness();
    rules(h, { classic: classic({ protected: false, checks: [] }) });
    h.github.failNext('branchRules', forbidden());
    const found = await preflight(h);
    expect(found.warnings).toEqual([]);
    expect(found.branch).toMatchObject({
      protected: false,
      requiredChecks: [],
      reviewsRequired: null,
      dismissStale: null,
    });
  });

  it('knows nothing of the rules when neither source can be read, and still answers', async () => {
    const h = harness();
    h.github.failNext('branchRules', suiteError('NOT_FOUND', 'Not Found'));
    h.github.failNext('branch', forbidden());
    const found = await preflight(h);
    expect(found.warnings).toEqual([]);
    expect(found.branch).toEqual({
      name: 'main',
      protected: null,
      requiredChecks: null,
      reviewsRequired: null,
      dismissStale: null,
      rulesUrl: 'https://github.com/acme/shop/settings/rules',
    });
  });

  it("doesn't claim advisoryOnly when a required check couldn't be read (#295)", async () => {
    const h = harness();
    rules(h, { rulesets: null, classic: classic({ checks: [], skippedChecks: 1 }) });
    expect((await preflight(h)).warnings).not.toContain('advisoryOnly');
  });

  it("says another check is required, but not this checklist's, and that QA isn't", async () => {
    const h = harness();
    rules(h, {
      rulesets: rulesets({ checks: [{ context: 'CI', app: false }] }),
      classic: classic({ checks: [{ context: 'CI', app: false }] }),
    });
    expect((await preflight(h)).warnings).toEqual(['advisoryOnly', 'checkNameDiffers']);
    rules(h, {});
    h.clock.now = new Date(h.clock.now.getTime() + PREFLIGHT_CACHE_MS);
    expect((await preflight(h, 128, 'Design')).warnings).toEqual(['advisoryOnly', 'checkNameDiffers']);
  });

  it('lists a check both sources require once, and keeps where each comes from', async () => {
    const h = harness();
    rules(h, {
      rulesets: rulesets({ checks: [QA_FROM_APP, { context: 'CI', app: false }] }),
      classic: classic({ checks: [{ context: 'QA', app: false }, QA_FROM_APP] }),
    });
    expect((await preflight(h)).branch.requiredChecks).toEqual([
      QA_FROM_APP,
      { context: 'CI', app: false },
      { context: 'QA', app: false },
    ]);
  });

  it("warns a token that a check pinned to an App won't take its commit status", async () => {
    const h = harness([token]);
    rules(h, {});
    const found = await preflight(h);
    expect(found).toMatchObject({ auth: 'token' });
    expect(found.warnings).toEqual(['statusNotAccepted']);
    rules(h, {
      rulesets: rulesets({ checks: [{ context: 'QA', app: false }] }),
      classic: classic({ checks: [] }),
    });
    h.clock.now = new Date(h.clock.now.getTime() + PREFLIGHT_CACHE_MS);
    expect((await preflight(h)).warnings).toEqual([]);
    // A token sign-in has no App installation to look for.
    expect(h.github.calls).not.toContain('installedRepositories');
  });

  it("warns when the App's installations don't reach the repository, unless the list was cut short", async () => {
    const h = harness();
    rules(h, {});
    h.github.installed = { items: [{ ...shop, name: 'docs' }], truncated: false };
    const found = await preflight(h);
    expect(found.warnings).toEqual(['appNotInstalled']);
    // No App slug in brand.json yet, so no install link (plan §1.2 item 12).
    expect(found.installUrl).toBeNull();
    h.github.installed = { items: [], truncated: true };
    h.clock.now = new Date(h.clock.now.getTime() + PREFLIGHT_CACHE_MS);
    expect((await preflight(h)).warnings).toEqual([]);
  });

  it('shows an admin the recommended ruleset as text, and no one else', async () => {
    const h = harness();
    rules(h, { rulesets: null, classic: classic({ protected: false, checks: [] }) });
    h.github.admin = true;
    const text = (await preflight(h, 128, 'Design')).recommendedRuleset!;
    expect(text.length).toBeLessThanOrEqual(RECOMMENDED_RULESET_MAX);
    expect(JSON.parse(text)).toEqual({
      name: 'Design sign-off',
      target: 'branch',
      enforcement: 'active',
      conditions: { ref_name: { include: ['refs/heads/main'], exclude: [] } },
      rules: [
        {
          type: 'pull_request',
          parameters: {
            required_approving_review_count: 1,
            dismiss_stale_reviews_on_push: true,
            require_code_owner_review: false,
            require_last_push_approval: false,
            required_review_thread_resolution: false,
          },
        },
        {
          type: 'required_status_checks',
          parameters: {
            strict_required_status_checks_policy: false,
            // No integration_id: the App's id isn't known until brand.json has it (Q16).
            required_status_checks: [{ context: 'Design' }],
          },
        },
      ],
    });
    h.github.admin = null;
    h.clock.now = new Date(h.clock.now.getTime() + PREFLIGHT_CACHE_MS);
    expect((await preflight(h)).recommendedRuleset).toBeNull();
  });

  it('keeps what it read of a base for 5 minutes, per repository and base', async () => {
    const h = harness();
    rules(h, {});
    rules(h, {}, 'release/1.x');
    await preflight(h);
    await preflight(h, 128, 'Design');
    await preflight(h, 134);
    const reads = () => h.github.calls.filter((c) => c === 'branchRules' || c === 'branch').length;
    expect(reads()).toBe(4);
    h.clock.now = new Date(h.clock.now.getTime() + PREFLIGHT_CACHE_MS - 1);
    await preflight(h);
    expect(reads()).toBe(4);
    h.clock.now = new Date(h.clock.now.getTime() + 1);
    await preflight(h);
    expect(reads()).toBe(6);
  });

  it('only reads: nothing is posted to GitHub', async () => {
    const h = harness();
    h.github.admin = true;
    rules(h, { rulesets: null, classic: classic({ protected: false, checks: [] }) });
    await preflight(h);
    expect(h.github.posts).toEqual([]);
  });

  it("fails like the panel for a pull request it cannot read, and for errors that aren't refusals", async () => {
    await expect(
      harness([]).service.preflight({ repository: shop, number: 128 }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'ACCOUNT_REQUIRED' });
    const h = harness();
    await expect(h.service.preflight({ repository: shop, number: 999 }, h.signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    rules(h, {});
    h.github.failNext('branchRules', suiteError('RATE_LIMITED', 'used up'));
    await expect(preflight(h)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});
