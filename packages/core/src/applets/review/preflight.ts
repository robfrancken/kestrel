import {
  isSuiteError,
  PREFLIGHT_CHECKS_MAX,
  type Account,
  type AccountAuth,
  type PreflightWarning,
  type PullPreflight,
  type RepoRef,
} from '@suite/contracts';

import { baseChecklists } from './checklists';
import { requireHost, sameLogin, type ReviewDeps } from './deps';
import type { HostingApi, RawBranch, RawBranchRules, RequiredCheck } from './hosting/api';

// Review design §2.2 and the Phase 2 plan §3.5 (REVIEW-13): what the tester should know before testing, read when a
// pull request opens. Branch rules come from rulesets (`GET /rules/branches/{b}`) and classic protection
// (`GET /branches/{b}`, which shows required checks but not review rules). A part GitHub refuses (403) or hides (404)
// stays unknown, and no warning is claimed from it. Preflight only reads: it never blocks testing, and the recommended
// ruleset is text for an admin to apply ({brand} has no Administration permission, and never writes rules).

export interface PreflightParams {
  repository: RepoRef;
  number: number;
  /** The check this checklist posts; else the base branch's project file names it. */
  check?: string;
}

export type Preflight = (params: PreflightParams, signal: AbortSignal) => Promise<PullPreflight>;

/** What is read of a base branch is kept this long, on top of the client's ETags. */
export const PREFLIGHT_CACHE_MS = 5 * 60_000;
/** Bases kept at most; the least recently read goes first. */
const CACHE_MAX = 100;

/** What preflight reads per repository and base. `undefined`: GitHub refused or hid it. */
interface BaseFacts {
  readAt: number;
  /** null: no ruleset applies. */
  rulesets: RawBranchRules | null | undefined;
  classic: RawBranch | undefined;
  /** The check the base's project file posts. */
  check: string;
  /** Whether the App's installations reach the repository; null when it can't be told (or a token signs in). */
  installed: boolean | null;
}

/** A part GitHub refuses (403) or hides (404) is unknown; any other failure is the caller's to see. */
async function readable<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (isSuiteError(error) && (error.code === 'REMOTE_FORBIDDEN' || error.code === 'NOT_FOUND'))
      return undefined;
    throw error;
  }
}

/** Each required check once, in the order the sources list them. */
function merged(...sources: (RequiredCheck[] | null)[]): RequiredCheck[] {
  const seen = new Set<string>();
  return sources
    .flatMap((checks) => checks ?? [])
    .filter((check) => {
      const key = `${check.app ? 'app' : 'any'}:${check.context}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

/** The branch rules an admin can import on GitHub: one approval, stale approvals dismissed, the check required. */
export function recommendedRuleset(branch: string, check: string): string {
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
          // The App's integration_id joins it once brand.json names the App (plan Q16).
          required_status_checks: [{ context: check }],
        },
      },
    ],
  };
  return JSON.stringify(ruleset, null, 2);
}

function warningsOf(
  facts: BaseFacts,
  required: RequiredCheck[],
  pull: {
    canPush: boolean | null;
    mine: boolean;
    auth: AccountAuth;
    check: string;
    checkRuns: boolean;
    pinned: boolean;
  },
): PreflightWarning[] {
  const { rulesets, classic } = facts;
  const rulesetsRead = rulesets !== undefined;
  const classicRead = classic !== undefined && classic.checks !== null;
  // A required check the contract can't hold (too long, or past the cap) might be any check: claim nothing (#295).
  const allSeen = (rulesets?.skippedChecks ?? 0) + (classic?.skippedChecks ?? 0) === 0;
  const requiresCheck = required.some((c) => c.context === pull.check);
  const found: [PreflightWarning, boolean][] = [
    ['noWriteAccess', pull.canPush === false],
    ['ownPullRequest', pull.mine],
    ['appNotInstalled', facts.installed === false],
    ['advisoryOnly', rulesetsRead && classicRead && allSeen && !requiresCheck],
    [
      'reviewsNotRequired',
      rulesetsRead && (rulesets?.reviewsRequired ?? 0) === 0 && classic?.protected === false,
    ],
    [
      'statusNotAccepted',
      pull.checkRuns && pull.auth === 'token' && required.some((c) => c.context === pull.check && c.app),
    ],
    ['checkNameDiffers', required.length > 0 && allSeen && !requiresCheck],
    // Review Phase 3 plan §3.3.5: where an approval is given to one head (GitLab), a project that keeps approvals after
    // new commits carries them to commits nobody tested.
    [
      'approvalsKept',
      // Kept approvals, or a setting the host doesn't show, are trusted less (security review of #358).
      pull.pinned && rulesetsRead && rulesets !== null && rulesets.dismissStale !== true,
    ],
  ];
  return found.filter(([, applies]) => applies).map(([warning]) => warning);
}

export function createPreflight(deps: ReviewDeps): Preflight {
  const cache = new Map<string, BaseFacts>();

  async function readBase(
    account: Account,
    api: HostingApi,
    repository: RepoRef,
    base: string,
    signal: AbortSignal,
  ): Promise<BaseFacts> {
    const key = JSON.stringify([account.id, repository.host, repository.owner, repository.name, base]);
    const now = deps.now().getTime();
    const kept = cache.get(key);
    if (kept && now - kept.readAt < PREFLIGHT_CACHE_MS) return kept;
    const [rulesets, classic, checklists, installations] = await Promise.all([
      readable(api.branchRules(account.id, repository, base, signal)),
      readable(api.branch(account.id, repository, base, signal)),
      baseChecklists(api, account.id, repository, base, signal),
      // Only an App sign-in on a host with installations can be missing one.
      api.capabilities.installations && account.auth === 'app'
        ? readable(api.installedRepositories(account.id, repository.host, signal))
        : undefined,
    ]);
    // A public repository reads without the App, but nothing can be posted to it: say so before testing.
    const reached = installations?.items.some(
      (r) =>
        r.owner.toLowerCase() === repository.owner.toLowerCase() &&
        r.name.toLowerCase() === repository.name.toLowerCase(),
    );
    const facts: BaseFacts = {
      readAt: now,
      rulesets,
      classic,
      check: checklists.check,
      installed: installations === undefined ? null : reached === true || installations.truncated,
    };
    cache.delete(key);
    cache.set(key, facts);
    const [oldest] = cache.keys();
    if (cache.size > CACHE_MAX && oldest !== undefined) cache.delete(oldest);
    return facts;
  }

  return async ({ repository, number, check }, signal) => {
    const { account, api } = requireHost(deps, repository.host);
    const [{ canPush, admin }, pull] = await Promise.all([
      api.repository(account.id, repository, signal),
      api.pull(account.id, repository, number, signal),
    ]);
    const facts = await readBase(account, api, repository, pull.baseRef, signal);
    const posts = check ?? facts.check;
    const rulesetChecks = facts.rulesets === undefined ? null : (facts.rulesets?.checks ?? []);
    const classicChecks = facts.classic?.checks ?? null;
    const required = merged(rulesetChecks, classicChecks);
    const mine = sameLogin(pull.author.login, account.login);
    return {
      canPush,
      admin,
      mine,
      auth: account.auth,
      check: posts,
      warnings: warningsOf(facts, required, {
        canPush,
        mine,
        auth: account.auth,
        check: posts,
        checkRuns: api.capabilities.checkRuns,
        pinned: api.capabilities.approvalPinnedToHead,
      }),
      // The install link needs the App's slug, which brand.json doesn't have yet (plan §1.2 item 12).
      installUrl: null,
      // A GitHub ruleset that requires the App's check run: nothing like it where the host has no check runs.
      recommendedRuleset:
        admin === true && api.capabilities.checkRuns ? recommendedRuleset(pull.baseRef, posts) : null,
      branch: {
        name: pull.baseRef,
        protected: facts.classic?.protected ?? null,
        requiredChecks:
          rulesetChecks === null && classicChecks === null ? null : required.slice(0, PREFLIGHT_CHECKS_MAX),
        reviewsRequired: facts.rulesets?.reviewsRequired ?? null,
        dismissStale: facts.rulesets ? facts.rulesets.dismissStale : null,
        rulesUrl: api.rulesPage(repository),
      },
    };
  };
}
