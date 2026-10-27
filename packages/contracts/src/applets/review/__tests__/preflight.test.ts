import { describe, expect, it } from 'vitest';

import { CORE_METHODS } from '#contracts/methods';
import { PREFLIGHT_WARNINGS, PullPreflightSchema, RECOMMENDED_RULESET_MAX } from '../index';

// Review Phase 2 plan §3.5 and §6.4: what preflight reports before testing. It reads only.

const repository = { host: 'github.com', owner: 'acme', name: 'shop' };
const preflight = {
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
    requiredChecks: [{ context: 'QA', app: true }],
    reviewsRequired: 1,
    dismissStale: true,
    rulesUrl: 'https://github.com/acme/shop/settings/rules',
  },
};

describe('preflight (review Phase 2 plan §3.5)', () => {
  it('names its warnings', () => {
    expect(PREFLIGHT_WARNINGS).toEqual([
      'noWriteAccess',
      'ownPullRequest',
      'appNotInstalled',
      'advisoryOnly',
      'reviewsNotRequired',
      'statusNotAccepted',
      'checkNameDiffers',
      'approvalsKept',
    ]);
  });

  it('reports what it could read, and null for what it couldn’t', () => {
    expect(PullPreflightSchema.parse(preflight)).toEqual(preflight);
    const unknown = {
      ...preflight,
      canPush: null,
      admin: null,
      auth: 'token',
      warnings: ['advisoryOnly'],
      branch: {
        name: 'main',
        protected: null,
        requiredChecks: null,
        reviewsRequired: null,
        dismissStale: null,
        rulesUrl: null,
      },
    };
    expect(PullPreflightSchema.parse(unknown)).toEqual(unknown);
  });

  it('bounds what GitHub sends and the ruleset text', () => {
    const ok = (patch: object) => PullPreflightSchema.safeParse({ ...preflight, ...patch }).success;
    expect(ok({ warnings: ['soon'] })).toBe(false);
    expect(ok({ recommendedRuleset: '{}' })).toBe(true);
    expect(ok({ recommendedRuleset: 'x'.repeat(RECOMMENDED_RULESET_MAX + 1) })).toBe(false);
    expect(ok({ installUrl: `https://github.com/${'x'.repeat(3000)}` })).toBe(false);
    const branch = (patch: object) => ok({ branch: { ...preflight.branch, ...patch } });
    expect(branch({ name: '--upload-pack=x' })).toBe(false);
    expect(branch({ requiredChecks: Array(51).fill({ context: 'QA', app: false }) })).toBe(false);
    expect(branch({ requiredChecks: [{ context: 'QA\nCI', app: false }] })).toBe(false);
    expect(branch({ reviewsRequired: -1 })).toBe(false);
  });

  it('takes the pull request and, optionally, the check to compare with', () => {
    const params = CORE_METHODS['review.preflight'].params;
    expect(params.safeParse({ repository, number: 128 }).success).toBe(true);
    expect(params.safeParse({ repository, number: 128, check: 'Design' }).success).toBe(true);
    expect(params.safeParse({ repository, number: 128, check: 'a\nb' }).success).toBe(false);
    expect(params.safeParse({ repository, number: 0 }).success).toBe(false);
  });
});
