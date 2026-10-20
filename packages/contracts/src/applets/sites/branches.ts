import { z } from 'zod';

import { EnvironmentKeySchema } from '#contracts/projects';
import {
  RiskClassSchema,
  RungSchema,
  Sha256HexSchema,
  type RiskClass,
  type Rung,
} from '#contracts/protection';
import { ConfirmationRequiredSchema, type ConfirmationRequired } from '#contracts/safety';
import { SiteSlugSchema } from './sites';

// Local sites design §9: run branch's plan and apply ("what you review is what runs"). Frozen in Phase 1 (WP 13.1) as
// the seam the `review` applet builds against; the core implements it in WP 13.7, the mock answers until then.

/** A pull request a branch run serves (review design §3.4): the plan warns when it comes from a fork. */
export interface BranchPullRequest {
  number: number;
  author: string; // the host's login, shown as "@bob"
  fork: boolean;
}

export const BRANCH_DATABASE_MODES = ['seed', 'migrate', 'empty', 'copy'] as const;
export type BranchDatabaseMode = (typeof BRANCH_DATABASE_MODES)[number];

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
  | { kind: 'remove'; siteId: string };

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
  head: { ref: string; sha: string | null }; // null until fetched
  pullRequest: BranchPullRequest | null;
  steps: BranchPlanStep[];
  env: { key: string; from: string | null; to: string | null; masked: boolean }[];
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

/** A control character (C0 or DEL): never part of a branch name. */
const hasControl = (text: string): boolean =>
  [...text].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/**
 * A branch name or ref as typed or sent by a hand-off: never an option (no leading `-`), no whitespace or control
 * characters. The core still runs `git check-ref-format --branch` and passes it after `--` (§9.1).
 */
export const BranchNameSchema = z
  .string()
  .min(1)
  .max(256)
  .refine((name) => !name.startsWith('-') && !/\s/.test(name) && !hasControl(name), {
    message: 'Not a branch name',
  });

export const BranchPullRequestSchema = z.strictObject({
  number: z.number().int().min(1).max(2_147_483_647),
  author: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
  fork: z.boolean(),
});

export const BranchDatabaseModeSchema = z.enum(BRANCH_DATABASE_MODES);

export const BranchPlanRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('create'),
    projectId: z.string(),
    environmentKey: EnvironmentKeySchema.optional(),
    branch: BranchNameSchema,
    remoteRef: BranchNameSchema.optional(),
    database: BranchDatabaseModeSchema.optional(),
    pullRequest: BranchPullRequestSchema.optional(),
  }),
  z.object({ kind: z.literal('resetDatabase'), siteId: z.string() }),
  z.object({ kind: z.literal('remove'), siteId: z.string() }),
]);

export const BranchStepIdSchema = z.string().regex(/^[a-z][A-Za-z]{0,31}(?:\.[1-9][0-9]{0,2})?$/);
export const BranchStepStateSchema = z.enum(['running', 'done', 'failed', 'skipped']);
export const BranchRunOutcomeSchema = z.enum(['ok', 'failed', 'cancelled']);

export const BranchPlanStepSchema = z.object({
  id: BranchStepIdSchema,
  title: z.string().max(1000),
  argv: z.array(z.string().max(4096)).max(64).nullable(),
  network: z.boolean(),
});

export const BranchPlanSchema = z.object({
  planId: Sha256HexSchema,
  kind: z.enum(['create', 'resetDatabase', 'remove']),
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
  env: z.array(
    z.object({
      key: z.string().min(1).max(256),
      from: z.string().max(4096).nullable(),
      to: z.string().max(4096).nullable(),
      masked: z.boolean(),
    }),
  ),
  database: z
    .object({
      engine: z.string(),
      name: z.string().min(1).max(128),
      connectionId: z.string().nullable(),
      statements: z.array(z.string()),
      confirmation: ConfirmationRequiredSchema.nullable(),
    })
    .nullable(),
  approval: z.object({
    riskClass: RiskClassSchema,
    rung: RungSchema,
    typedText: z.string().max(256).nullable(),
  }),
  warnings: z.array(z.enum(BRANCH_WARNINGS)),
});
