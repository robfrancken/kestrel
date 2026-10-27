import { z } from 'zod';

import { isRefName } from '#contracts/git';
import { EnvironmentKeySchema, isSecretKeyName } from '#contracts/projects';
import {
  RiskClassSchema,
  RungSchema,
  Sha256HexSchema,
  type RiskClass,
  type Rung,
} from '#contracts/protection';
import { ConfirmationRequiredSchema, type ConfirmationRequired } from '#contracts/safety';
import { BranchStepIdSchema, SiteSlugSchema } from './sites';

// Local sites design §9: run branch's plan and apply ("what you review is what runs"). Frozen in Phase 1 (WP 13.1) as
// the seam the `review` applet builds against; the core implements it in WP 13.7, the mock answers until then.

/** A pull request a branch run serves (review design §3.4): the plan warns when it comes from a fork. */
export interface BranchPullRequest {
  number: number;
  author: string; // the host's login, shown as "@bob"; a bot's ends in [bot]
  fork: boolean;
  // The head commit the user reviewed (40 lowercase hex). When it's sent, the plan shows it as head.sha, and the core
  // refuses a run whose fetched commit differs. Optional, so older callers still parse.
  headSha?: string;
}

export const BRANCH_DATABASE_MODES = ['seed', 'migrate', 'empty', 'copy'] as const;
export type BranchDatabaseMode = (typeof BRANCH_DATABASE_MODES)[number];

/**
 * Review Phase 2 plan §1.2 item 1: `update` moves a running branch site to a new head (fetch, check the commit out,
 * install where lockfiles changed, migrate without seeding, build, restart), keeping its database. With a pull
 * request's `headSha`, the run refuses a fetched commit that differs. The core plans it from WP 13.x (review Phase 2
 * PR 8); until then it rejects UNSUPPORTED.
 */
export type BranchPlanRequest =
  | {
      kind: 'create';
      projectId: string;
      environmentKey?: string;
      branch: string;
      remoteRef?: string;
      database?: BranchDatabaseMode;
      pullRequest?: BranchPullRequest;
    }
  | { kind: 'resetDatabase'; siteId: string }
  | { kind: 'remove'; siteId: string }
  | { kind: 'update'; siteId: string; pullRequest?: BranchPullRequest };

/** Step ids in run order (§9.1); `setup` and `build` repeat per command as `setup.1`, `build.2`, … */
export const BRANCH_STEPS = [
  'fetch',
  'worktree',
  'env',
  'vendor',
  'nodeModules',
  'database',
  'migrate',
  'seed',
  'setup',
  'build',
  'start',
  // update (review Phase 2 plan §1.2 item 1): the worktree moves to the new commit, and the site restarts
  'checkout',
  'restart',
  // remove (§9.2)
  'stop',
  'dropDatabase',
  'removeWorktree',
  'forget',
] as const;
export type BranchStep = (typeof BRANCH_STEPS)[number];

export const BRANCH_WARNINGS = [
  'dirtyWorktree',
  'branchCheckedOut',
  'lockfileDiffers',
  'noConnection',
  'noSeeder',
  'noRouter',
  // beyond spec §9.2: the review design's ask (§3.4), "This runs code from @bob's fork".
  'fork',
  // An untrusted run (isUntrustedBranchRun): secret-looking .env values were written empty for it.
  'secretsWithheld',
  // The linked connection's host or port differs from the .env's DB_HOST/DB_PORT: the database step would create the
  // database on one server and migrate would reach another.
  'dbHostMismatch',
] as const;
export type BranchWarning = (typeof BRANCH_WARNINGS)[number];

export interface BranchPlanStep {
  id: string; // a BranchStep, or `setup.<n>` / `build.<n>`
  title: string; // the core's description, shown when the UI has no label for the id (a recipe command)
  argv: string[] | null; // the command it runs, if it runs one
  network: boolean; // "reaches the network" (D9)
}

export interface BranchPlan {
  planId: string; // SHA-256 of the plan's canonical JSON
  kind: BranchPlanRequest['kind'];
  site: { name: string; slug: string; url: string; worktreePath: string };
  head: { ref: string; sha: string | null }; // the pull request's headSha, else null until fetched
  pullRequest: BranchPullRequest | null;
  steps: BranchPlanStep[];
  env: { key: string; from: string | null; to: string | null; masked: boolean }[]; // masked: from and to are null
  database: {
    engine: string;
    name: string;
    connectionId: string | null;
    statements: string[];
    confirmation: ConfirmationRequired | null;
  } | null;
  approval: { riskClass: RiskClass; rung: Rung; typedText: string | null };
  warnings: BranchWarning[];
}

export type BranchStepState = 'running' | 'done' | 'failed' | 'skipped';
export type BranchRunOutcome = 'ok' | 'failed' | 'cancelled';

/** A branch name as typed or sent by a hand-off. */
export const BranchNameSchema = z
  .string()
  .min(1)
  .max(256)
  .refine(isRefName, { message: 'Not a branch name' });

/** sites.branches.refs lists at most this many branches of each kind. */
export const MAX_BRANCH_REFS = 500;

/**
 * beyond spec §9.1: the branches the Run branch dialog suggests, most recent commit first. `local` holds the
 * repository's own branches (`refs/heads/*`); `remote` holds origin's branches as its last fetch saw them
 * (`refs/remotes/origin/*`, without `origin/` and HEAD), only those with no local branch of the same name. Either name
 * goes in a create plan's `branch` as it is: a branch that isn't local is fetched from origin. A name that isn't a valid
 * branch name is left out.
 */
export interface BranchRefs {
  local: string[];
  remote: string[];
}

export const BranchRefsSchema = z.object({
  local: z.array(BranchNameSchema).max(MAX_BRANCH_REFS),
  remote: z.array(BranchNameSchema).max(MAX_BRANCH_REFS),
});

/** What run branch may fetch: a pull request's head, or a branch. Never a refspec, a tag or another namespace. */
// Review Phase 3 plan §6.6: a GitLab merge request's head, refs/merge-requests/<iid>/head, as a pull request's.
export const REMOTE_REF_PATTERN =
  /^refs\/(?:pull\/[1-9][0-9]{0,9}\/head|merge-requests\/[1-9][0-9]{0,9}\/head|heads\/.+)$/;

export const RemoteRefSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((ref) => REMOTE_REF_PATTERN.test(ref) && isRefName(ref), {
    message: 'Not refs/pull/<n>/head, refs/merge-requests/<n>/head or refs/heads/<branch>',
  });

export const BranchPullRequestSchema = z.strictObject({
  number: z.number().int().min(1).max(2_147_483_647),
  // A login, or a bot's (dependabot[bot], renovate[bot]).
  author: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}(?:\[bot\])?$/),
  fork: z.boolean(),
  headSha: z
    .string()
    .regex(/^[0-9a-f]{40}$/)
    .optional(),
});

/**
 * True when a create runs code from someone the user doesn't work with: a fork's pull request, or any `refs/pull/*`
 * run that doesn't say `fork: false`. Its plan withholds secret-looking `.env` values (`secretsWithheld`).
 */
export function isUntrustedBranchRun(
  request: Pick<Extract<BranchPlanRequest, { kind: 'create' }>, 'remoteRef' | 'pullRequest'>,
): boolean {
  const ref = request.remoteRef;
  return (
    request.pullRequest?.fork ?? (ref === undefined ? false : /^refs\/(?:pull|merge-requests)\//.test(ref))
  );
}

export const BranchDatabaseModeSchema = z.enum(BRANCH_DATABASE_MODES);

export const BranchPlanRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    projectId: z.string(),
    environmentKey: EnvironmentKeySchema.optional(),
    branch: BranchNameSchema,
    remoteRef: RemoteRefSchema.optional(),
    database: BranchDatabaseModeSchema.optional(),
    pullRequest: BranchPullRequestSchema.optional(),
  }),
  z.object({ kind: z.literal('resetDatabase'), siteId: z.string() }),
  z.object({ kind: z.literal('remove'), siteId: z.string() }),
  z.strictObject({
    kind: z.literal('update'),
    siteId: z.string(),
    pullRequest: BranchPullRequestSchema.optional(),
  }),
]);

export const BranchStepStateSchema = z.enum(['running', 'done', 'failed', 'skipped']);
export const BranchRunOutcomeSchema = z.enum(['ok', 'failed', 'cancelled']);

/** A URL that carries a password (`mysql://shop:secret@127.0.0.1/shop`, `redis://:secret@host`). */
export function hasUrlCredentials(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\/[^/?#@\s]*:[^/?#@\s]*@/i.test(value);
}

/**
 * One `.env` change of a branch plan. A masked row shows no value at all (`from` and `to` are null); a key that looks
 * secret, or a value that is a URL with a password (DATABASE_URL), is always masked (local sites design §4.9).
 */
export const BranchEnvChangeSchema = z
  .object({
    key: z.string().min(1).max(256),
    from: z.string().max(4096).nullable(),
    to: z.string().max(4096).nullable(),
    masked: z.boolean(),
  })
  .refine(
    (row) =>
      row.masked
        ? row.from === null && row.to === null
        : !isSecretKeyName(row.key) && ![row.from, row.to].some((v) => v !== null && hasUrlCredentials(v)),
    { message: 'A secret .env value is masked, with from and to null' },
  );

export const BranchPlanStepSchema = z.object({
  id: BranchStepIdSchema,
  title: z.string().max(1000),
  argv: z.array(z.string().max(4096)).max(64).nullable(),
  network: z.boolean(),
});

export const BranchPlanSchema = z.object({
  planId: Sha256HexSchema,
  kind: z.enum(['create', 'resetDatabase', 'remove', 'update']),
  site: z.object({
    name: z.string().min(1).max(200),
    slug: SiteSlugSchema,
    url: z.string().max(2048),
    worktreePath: z.string().min(1).max(4096),
  }),
  head: z.object({
    ref: z.string().min(1).max(256),
    sha: z
      .string()
      .regex(/^[0-9a-f]{40,64}$/)
      .nullable(),
  }),
  pullRequest: BranchPullRequestSchema.nullable(),
  steps: z.array(BranchPlanStepSchema).max(200),
  env: z.array(BranchEnvChangeSchema).max(256),
  database: z
    .object({
      engine: z.string(),
      name: z.string().min(1).max(128),
      connectionId: z.string().nullable(),
      statements: z.array(z.string().max(65_536)).max(100),
      confirmation: ConfirmationRequiredSchema.nullable(),
    })
    .nullable(),
  approval: z.object({
    riskClass: RiskClassSchema,
    rung: RungSchema,
    typedText: z.string().max(256).nullable(),
  }),
  warnings: z.array(z.enum(BRANCH_WARNINGS)).max(BRANCH_WARNINGS.length),
});
