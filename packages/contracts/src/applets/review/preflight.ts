import { z } from 'zod';

import { AccountAuthSchema, type AccountAuth } from '#contracts/accounts';
import { CheckNameSchema } from './checklists';
import { GitRefNameSchema } from './repos';
import { URL_MAX } from './sessions';

// Review design §2.2 and the Phase 2 plan §3.5: what the tester should know before testing, read when a pull request
// opens. It reads only, and never blocks testing. Branch rules come from rulesets (`GET /rules/branches/{b}`) and from
// classic protection (`GET /branches/{b}`, which shows required checks to anyone who can read the repository, but not
// its review rules); null is what couldn't be read.

export const PREFLIGHT_WARNINGS = [
  'noWriteAccess', // the account can't push: the approval is recorded but doesn't count
  'ownPullRequest', // only Comment only
  'appNotInstalled', // with installUrl once brand.json has the App's slug
  'advisoryOnly', // neither rulesets nor protection require the check: the sign-off is a record only
  'reviewsNotRequired', // rulesets read and none asks for an approving review, and classic protection is off
  'statusNotAccepted', // token mode, and the required check is pinned to an app: a commit status won't count
  'checkNameDiffers', // a check is required, but not the one this checklist posts
  'approvalsKept', // Phase 3, GitLab: approvals survive new commits, so one says nothing about the head by itself
] as const;
export type PreflightWarning = (typeof PREFLIGHT_WARNINGS)[number];

/** The recommended branch rules are JSON text in the shape of GitHub's ruleset import, at most this long. */
export const RECOMMENDED_RULESET_MAX = 8 * 1024;
export const PREFLIGHT_CHECKS_MAX = 50;

export interface PullPreflight {
  canPush: boolean | null;
  admin: boolean | null;
  mine: boolean;
  auth: AccountAuth;
  check: string; // the check this checklist posts, compared with the required ones
  warnings: PreflightWarning[];
  installUrl: string | null;
  /** For an admin only; {brand} never writes it. */
  recommendedRuleset: string | null;
  branch: {
    name: string;
    protected: boolean | null;
    requiredChecks: { context: string; app: boolean }[] | null; // `app`: pinned to a GitHub App
    reviewsRequired: number | null;
    dismissStale: boolean | null;
    rulesUrl: string | null; // the repository's rules page, on the account's host
  };
}

export const PreflightWarningSchema = z.enum(PREFLIGHT_WARNINGS);

const url = z.string().max(URL_MAX).nullable();

export const PullPreflightSchema = z.object({
  canPush: z.boolean().nullable(),
  admin: z.boolean().nullable(),
  mine: z.boolean(),
  auth: AccountAuthSchema,
  check: CheckNameSchema,
  warnings: z.array(PreflightWarningSchema).max(PREFLIGHT_WARNINGS.length),
  installUrl: url,
  recommendedRuleset: z.string().max(RECOMMENDED_RULESET_MAX).nullable(),
  branch: z.object({
    name: GitRefNameSchema,
    protected: z.boolean().nullable(),
    requiredChecks: z
      .array(z.object({ context: CheckNameSchema, app: z.boolean() }))
      .max(PREFLIGHT_CHECKS_MAX)
      .nullable(),
    reviewsRequired: z.number().int().min(0).max(10).nullable(),
    dismissStale: z.boolean().nullable(),
    rulesUrl: url,
  }),
});
