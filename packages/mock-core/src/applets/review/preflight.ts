import {
  repoSlug,
  type Account,
  type PreflightWarning,
  type PullPreflight,
  type RepoRef,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { baseChecklists, pull, repo } from './github';

// Preflight in the mock (review Phase 2 plan §3.5), from the fixtures' branch rules: acme/shop's main has none (the
// sign-off is a record only, and ana, an admin, sees the recommended rules), acme/docs' main requires QA from the App
// and one review but ana can't push, and #134 is ana's own. It reads only.

/** The ruleset text an admin can import on GitHub: one approval, stale approvals dismissed, the check required. */
function recommendedRuleset(branch: string, check: string): string {
  const ruleset = {
    name: `${check} sign-off`,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: [`refs/heads/${branch}`], exclude: [] } },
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
          required_status_checks: [{ context: check }],
        },
      },
    ],
  };
  return JSON.stringify(ruleset, null, 2);
}

export function preflight(
  mock: MockState,
  repository: RepoRef,
  number: number,
  account: Account,
  check?: string,
): PullPreflight {
  const found = repo(mock, repository);
  const p = pull(mock, repository, number);
  const name = check ?? baseChecklists(mock, repository, p.baseRef).check;
  const rules = found.rules?.[p.baseRef] ?? { rulesets: null, classic: null };
  const required = [...(rules.rulesets?.checks ?? []), ...(rules.classic?.checks ?? [])];
  const mine = p.author.login === account.login;
  const warnings: PreflightWarning[] = [];
  if (!found.canPush) warnings.push('noWriteAccess');
  if (mine) warnings.push('ownPullRequest');
  if (rules.classic !== null && required.length === 0) warnings.push('advisoryOnly');
  if (rules.classic !== null && rules.rulesets === null && !rules.classic.protected)
    warnings.push('reviewsNotRequired');
  if (account.auth === 'token' && required.some((c) => c.context === name && c.app))
    warnings.push('statusNotAccepted');
  if (required.length > 0 && !required.some((c) => c.context === name)) warnings.push('checkNameDiffers');
  // Review Phase 3 plan §3.3.5: a GitLab project that keeps approvals after new commits.
  if (account.kind === 'gitlab' && found.keepsApprovals === true) warnings.push('approvalsKept');
  const checks = rules.classic === null && rules.rulesets === null ? null : required;
  return {
    canPush: found.canPush,
    admin: found.admin ?? false,
    mine,
    auth: account.auth,
    check: name,
    warnings,
    installUrl: null,
    recommendedRuleset: found.admin ? recommendedRuleset(p.baseRef, name) : null,
    branch: {
      name: p.baseRef,
      protected: rules.classic?.protected ?? null,
      requiredChecks: checks,
      reviewsRequired: rules.rulesets?.reviewsRequired ?? null,
      dismissStale: rules.rulesets?.dismissStale ?? null,
      rulesUrl: `https://${repository.host}/${repoSlug(repository)}/settings/rules`,
    },
  };
}
