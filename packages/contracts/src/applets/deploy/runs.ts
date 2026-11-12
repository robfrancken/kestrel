import { z } from 'zod';

import { SuiteErrorSchema, type SuiteError } from '#contracts/errors';
import {
  ReleaseGateModeSchema,
  ReleaseGateResultSchema,
  ReleaseGateStateSchema,
  type ReleaseGateMode,
  type ReleaseGateResult,
  type ReleaseGateState,
} from '#contracts/gates';
import {
  Sha256HexSchema,
  RungSchema,
  RungSourceSchema,
  TeamOriginSchema,
  type Rung,
  type RungSource,
  type TeamOrigin,
} from '#contracts/protection';
import { SafetyReasonSchema, type SafetyReason } from '#contracts/safety';
import { utf8Text } from '#contracts/text';
import { DEPLOY_SERVERS_MAX, DeployStrategySchema, type DeployStrategy } from './recipe';

// Deploy applet design §3.4–§3.9: runs, their steps and plans, and what the timeline records. A run is one stage
// sequence on one Server: prepare, then (after approval) activate, or a rollback or script stage on its own. Deploy
// Phase 2 plan §3.7: an environment with several Servers runs one leg per Server, prepared together, approved once and
// switched together; `servers` holds each leg, and the run's own fields are the migrate Server's.

/**
 * A deploy id: the core's random id. It names the run's folder on the server, so it is a single path segment, and it
 * never starts with `-`.
 */
export const DEPLOY_ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;

export type DeployRunKind = 'deploy' | 'rollback';

export type DeployRunState =
  | 'preparing'
  | 'awaitingApproval'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'discarded' // a prepared deploy cancelled before approval, or one the next deploy found abandoned
  | 'detached'; // the core lost the run (a restart, an unreachable server): deploy.runs.get re-attaches

/** The states a run never leaves. */
export const DEPLOY_FINAL_STATES: readonly DeployRunState[] = [
  'succeeded',
  'failed',
  'cancelled',
  'discarded',
];

export type DeployStage = 'prepare' | 'activate' | 'rollback' | 'script';

export type DeployStepState = 'pending' | 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled';

/**
 * A step id (§3.4): a built-in step, or a recipe line as `<list>:<n>`, numbered from 1 in its list (`build:2` is the
 * second build line).
 */
export const DEPLOY_STEP_ID_PATTERN =
  /^(?:lock|fetch|upload|checkout|shared|pretend|migrate|switch|health|prune|unlock|(?:build|beforeSwitch|afterSwitch|steps):[1-9]\d{0,2})$/;

/**
 * beyond spec §3.8: `command` replaces `label`. It is the recipe line for a recipe step (and migrate's `run`), and
 * null for a built-in step, which the UI names from its locale by id.
 */
export interface DeployStep {
  id: string;
  stage: DeployStage;
  command: string | null;
  state: DeployStepState;
  startedAt: string | null;
  durationMs: number | null;
  exitCode: number | null;
}

export interface DeployCommit {
  sha: string; // the full SHA
  subject: string;
  author: string;
  at: string; // ISO, the commit date
}

export type DeployMigrationsStatus = 'none' | 'pending' | 'notPreviewed' | 'failed';

export type DeployBinding = string | number | boolean | null;

export interface DeployStatement {
  sql: string;
  bindings: DeployBinding[];
  flags: SafetyReason[]; // the database applet's classifier, for the reported driver
}

/**
 * The migrations a deploy will run (§3.5). 'none': nothing pending, or the run migrates nothing (a rollback, or a
 * recipe without a migrate step). 'notPreviewed': `preview: 'none'`, plain PHP, or the script strategy, whose steps
 * may migrate. 'failed': the preview itself failed: `error` says why, the plan warns `noMigrationPreview`, and the
 * deploy can still be approved, at the `typed` rung at least. `error` is masked on the server and by the core's
 * redactor, but it is the server's own text and may still hold a secret: never log it. beyond spec §3.8:
 * `tableMissing` says the database has no migrations table, so every migration counts as pending.
 */
export interface DeployMigrations {
  status: DeployMigrationsStatus;
  driver: string | null; // Laravel's driver name: mysql, mariadb, pgsql, sqlite, sqlsrv
  pending: { name: string; statements: DeployStatement[] }[];
  tableMissing: boolean;
  error: string | null;
}

export type DeployWarning =
  | 'notEnvironmentBranch'
  | 'destructiveMigrations'
  | 'noHealthCheck'
  | 'noMigrationPreview'
  | 'recipeChanged'
  | 'migrationsNotUndone'
  | 'gateNotMet'; // a `required` release gate isn't approved (WP 15.8)

/** The effective `deploy` rung for the run's environment, and where it came from. */
export interface DeployRungInfo {
  rung: Rung;
  source: RungSource;
  team: TeamOrigin | null;
}

/** A step still to run, as the plan shows it: every command that runs after approval. */
export interface DeployPlanStep {
  id: string;
  stage: DeployStage;
  command: string | null;
}

/** One Server's release in a plan for several Servers (deploy Phase 2 plan §3.7). */
export interface DeployPlanServer {
  serverId: string;
  serverName: string;
  releaseId: string | null;
  previous: { releaseId: string; sha: string | null } | null;
  migrate: boolean;
}

/**
 * What gets approved (§3.6). `hash` is SHA-256 over the plan's facts: the target (Server and path), the ref and
 * commit, the release, every step with its command, the migration statements with their bindings, the recipe, and the
 * plan's `createdAt`, so every plan, a refreshed one too, has its own.
 * deploy.approve must name it (`planHash`), so the approval covers exactly the plan the user saw; deploy.refreshPlan
 * makes a new one. `rung` is the effective `deploy` rung, raised to `typed` at least when the migration preview failed.
 * `commit` and `releaseId` are null for the script strategy, which fetches nothing and builds no release. `previous`
 * is the live release being replaced (or rolled back from). `serverReaches` lists the hosts the server
 * itself will contact, from the recipe (`github.com:22`, `repo.packagist.org`); user hooks may reach others.
 * `recipeChanged` is a unified line diff against this machine's last deploy to the environment.
 */
export interface DeployPlan {
  kind: DeployRunKind;
  ref: string; // what was asked for: a branch, a tag, a SHA, or the release id for a rollback
  commit: DeployCommit | null;
  commits: DeployCommit[]; // since the live release, newest first, at most DEPLOY_PLAN_COMMITS_MAX
  moreCommits: number;
  previous: { releaseId: string; sha: string | null } | null;
  releaseId: string | null;
  migrations: DeployMigrations;
  steps: DeployPlanStep[];
  warnings: DeployWarning[];
  serverReaches: string[];
  rung: DeployRungInfo;
  recipeChanged: { diff: string } | null;
  // Deploy Phase 2 plan §5.3. `servers`: each Server's release, [] for one Server; the hash covers every Server's
  // stages. `gates`: the release gates' results (WP 15.8). `upload`: the archive's size for the upload source.
  servers: DeployPlanServer[];
  gates: ReleaseGateResult[];
  upload: { bytes: number } | null;
  hash: string; // lowercase hex SHA-256
  createdAt: string;
  expiresAt: string; // createdAt + 15 minutes (PREVIEW_TTL_MS): deploy.refreshPlan after that
}

/**
 * A migration a pending commit adds (deploy.pending), by its file name without `.php`. `destructive`: its `up()` drops
 * or renames a table or column, changes a column, or runs raw SQL that drops, truncates or deletes, as a static read
 * of the file finds. It is a hint for the list: the deploy's own preview (DeployMigrations) is what the plan warns on.
 */
export interface DeployPendingMigration {
  name: string;
  destructive: boolean;
}

/** A commit on the environment's branch that isn't live yet, with the migrations it adds (Laravel's folder). */
export interface DeployPendingCommit extends DeployCommit {
  migrations: DeployPendingMigration[]; // in file-name order, at most DEPLOY_PENDING_MIGRATIONS_MAX
}

/**
 * 'listed': the commits from the live release to the branch head, newest first; with nothing live, the branch's newest.
 * 'noBranch': this machine's repository has no branch by that name. 'liveUnknown': it doesn't have the live release's
 * commit (fetch first), or the live release names none. Only 'listed' lists commits.
 */
export type DeployPendingStatus = 'listed' | 'noBranch' | 'liveUnknown';

/**
 * deploy.pending (UI-8): what is on the environment's branch, in the Project folder on this machine, and not on its
 * Server yet. `live` is the Server's live release, as deploy.releases.list reads it; `commits` is bounded as a plan's.
 */
export interface DeployPending {
  branch: string;
  status: DeployPendingStatus;
  live: { releaseId: string; sha: string | null } | null;
  commits: DeployPendingCommit[]; // at most DEPLOY_PLAN_COMMITS_MAX
  moreCommits: number;
}

/** One line of the Activity list and the sidebar: a run without its steps and plan. */
export interface DeployRunSummary {
  deployId: string;
  projectId: string;
  environmentKey: string;
  kind: DeployRunKind;
  strategy: DeployStrategy;
  serverId: string | null; // null once the Server record is gone
  serverName: string;
  path: string;
  branch: string | null;
  sha: string | null; // null until fetch resolves it
  commitSubject: string | null; // beyond spec §3.8: the Activity row's text
  releaseId: string | null;
  state: DeployRunState;
  startedAt: string;
  finishedAt: string | null;
  failedStep: string | null;
  revertedTo: string | null; // the release a failed health check switched back to
  live: boolean; // the run's release is (or was left) live: a cancel after the switch
  serverCount: number; // deploy Phase 2 plan §3.7: how many Servers the run deploys to
  partial: boolean; // some Servers switched and one failed after its switch: Roll back all
}

/**
 * A leg's state (deploy Phase 2 plan §3.7): `waiting` is prepared and through `beforeSwitch`, holding at the barrier
 * until every other leg is too; `reverted` is a failed health check that switched it back.
 */
export type DeployRunServerState =
  | 'pending'
  | 'preparing'
  | 'prepared'
  | 'preswitch'
  | 'waiting'
  | 'switching'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'reverted';

/** One Server's leg of a run. `serverId` is null once the Server record is gone. */
export interface DeployRunServer {
  serverId: string | null;
  serverName: string;
  migrate: boolean;
  state: DeployRunServerState;
  releaseId: string | null;
  previousReleaseId: string | null;
  sha: string | null;
  failedStep: string | null;
  revertedTo: string | null;
  live: boolean;
  steps: DeployStep[];
}

/**
 * A whole run (deploy.runs.get). `failedTail` is the failed step's last 100 lines (≤ 16 KiB), masked on the server and
 * by the core's redactor.
 */
export interface DeployRun extends DeployRunSummary {
  ref: string | null;
  previousReleaseId: string | null;
  approvalId: string | null;
  steps: DeployStep[];
  plan: DeployPlan | null;
  failedTail: string | null;
  error: SuiteError | null;
  servers: DeployRunServer[]; // each Server's leg; [] for a run on one Server
}

/** A release gate's result as the timeline records it (WP 15.8): `overridden` with the reason the user gave. */
export interface DeployTimelineGate {
  gate: string;
  mode: ReleaseGateMode;
  state: ReleaseGateState;
  overridden: boolean;
  reason: string | null;
}

/** `data` of the run's timeline entries (§3.9): ids and names only, no output. */
export interface DeployTimelineData {
  deployId: string;
  kind: DeployRunKind;
  strategy: DeployStrategy;
  server: string; // the Server's name
  path: string;
  branch: string | null;
  sha: string | null;
  releaseId: string | null;
  previousReleaseId: string | null;
  migrations: { count: number; destructive: number } | null;
  approvalId: string | null;
  failedStep: string | null;
  revertedTo: string | null;
  durationMs: number | null;
  servers?: string[]; // the Servers' names, for a run on several
  gates?: DeployTimelineGate[];
}

export const DEPLOY_PLAN_COMMITS_MAX = 50;
/** The migrations deploy.pending lists for one commit. */
export const DEPLOY_PENDING_MIGRATIONS_MAX = 50;
/** Every step a stage can have: the built-ins and every recipe line. */
export const DEPLOY_PLAN_STEPS_MAX = 420;
export const DEPLOY_SERVER_REACHES_MAX = 50;
export const DEPLOY_MIGRATIONS_ERROR_MAX_BYTES = 4096;
export const DEPLOY_FAILED_TAIL_MAX_BYTES = 16 * 1024;
export const DEPLOY_LOG_CHUNK_MAX_BYTES = 256 * 1024;
const MIB = 1024 * 1024;

const count = z.number().int().nonnegative();
// A full SHA-1, or SHA-256 for a repository in git's SHA-256 format.
const sha = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/);
const iso = z.string();

export const DeployIdSchema = z.string().regex(DEPLOY_ID_PATTERN);

/** A Server id, a change set id or a page cursor: an id the core made, 1–256 characters (review of #263). */
export const DEPLOY_RECORD_ID_MAX_LENGTH = 256;
export const DeployRecordIdSchema = z.string().min(1).max(DEPLOY_RECORD_ID_MAX_LENGTH);
/** A time the core wrote, ISO 8601, bounded as ids are (deploy Phase 4 plan §5.4). */
export const DeployTimeSchema = z.string().min(1).max(64);
export const DeployRunKindSchema = z.enum(['deploy', 'rollback']);
export const DeployRunStateSchema = z.enum([
  'preparing',
  'awaitingApproval',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'discarded',
  'detached',
]);
export const DeployStageSchema = z.enum(['prepare', 'activate', 'rollback', 'script']);
export const DeployStepStateSchema = z.enum(['pending', 'running', 'ok', 'failed', 'skipped', 'cancelled']);
export const DeployStepIdSchema = z.string().regex(DEPLOY_STEP_ID_PATTERN);

export const DeployStepSchema = z.object({
  id: DeployStepIdSchema,
  stage: DeployStageSchema,
  command: z.string().nullable(),
  state: DeployStepStateSchema,
  startedAt: iso.nullable(),
  durationMs: count.nullable(),
  exitCode: z.number().int().nullable(),
});

export const DeployCommitSchema = z.object({
  sha,
  subject: z.string().max(1000),
  author: z.string().max(256),
  at: iso,
});

export const DeployMigrationsStatusSchema = z.enum(['none', 'pending', 'notPreviewed', 'failed']);
export const DeployBindingSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);

export const DeployStatementSchema = z.object({
  sql: z.string().max(MIB),
  bindings: z.array(DeployBindingSchema).max(10_000),
  flags: z.array(SafetyReasonSchema),
});

export const DeployMigrationsSchema = z.object({
  status: DeployMigrationsStatusSchema,
  driver: z.string().nullable(),
  pending: z
    .array(z.object({ name: z.string().max(512), statements: z.array(DeployStatementSchema).max(1000) }))
    .max(1000),
  tableMissing: z.boolean(),
  error: utf8Text(DEPLOY_MIGRATIONS_ERROR_MAX_BYTES, 'A migration preview error').nullable(),
});

export const DeployWarningSchema = z.enum([
  'notEnvironmentBranch',
  'destructiveMigrations',
  'noHealthCheck',
  'noMigrationPreview',
  'recipeChanged',
  'migrationsNotUndone',
  'gateNotMet',
]);

export const DeployRungInfoSchema = z.object({
  rung: RungSchema,
  source: RungSourceSchema,
  team: TeamOriginSchema.nullable(),
});

export const DeployPlanStepSchema = z.object({
  id: DeployStepIdSchema,
  stage: DeployStageSchema,
  command: z.string().nullable(),
});

export const DeployPlanServerSchema = z.object({
  serverId: z.string(),
  serverName: z.string(),
  releaseId: z.string().nullable(),
  previous: z.object({ releaseId: z.string(), sha: sha.nullable() }).nullable(),
  migrate: z.boolean(),
});

/** Release gates one plan shows: one per provider. */
export const DEPLOY_PLAN_GATES_MAX = 20;

export const DeployPlanSchema = z.object({
  kind: DeployRunKindSchema,
  ref: z.string(),
  commit: DeployCommitSchema.nullable(),
  commits: z.array(DeployCommitSchema).max(DEPLOY_PLAN_COMMITS_MAX),
  moreCommits: count,
  previous: z.object({ releaseId: z.string(), sha: sha.nullable() }).nullable(),
  releaseId: z.string().nullable(),
  migrations: DeployMigrationsSchema,
  steps: z.array(DeployPlanStepSchema).max(DEPLOY_PLAN_STEPS_MAX),
  warnings: z.array(DeployWarningSchema),
  serverReaches: z.array(z.string().max(255)).max(DEPLOY_SERVER_REACHES_MAX),
  rung: DeployRungInfoSchema,
  recipeChanged: z.object({ diff: z.string().max(64 * 1024) }).nullable(),
  servers: z
    .array(DeployPlanServerSchema)
    .max(DEPLOY_SERVERS_MAX)
    .default(() => []),
  gates: z
    .array(ReleaseGateResultSchema)
    .max(DEPLOY_PLAN_GATES_MAX)
    .default(() => []),
  upload: z.object({ bytes: count }).nullable().default(null),
  hash: Sha256HexSchema,
  createdAt: iso,
  expiresAt: iso,
});

export const DeployPendingStatusSchema = z.enum(['listed', 'noBranch', 'liveUnknown']);

export const DeployPendingSchema = z.object({
  branch: z.string().max(255),
  status: DeployPendingStatusSchema,
  live: z.object({ releaseId: z.string(), sha: sha.nullable() }).nullable(),
  commits: z
    .array(
      DeployCommitSchema.extend({
        migrations: z
          .array(z.object({ name: z.string().max(512), destructive: z.boolean() }))
          .max(DEPLOY_PENDING_MIGRATIONS_MAX),
      }),
    )
    .max(DEPLOY_PLAN_COMMITS_MAX),
  moreCommits: count,
});

export const DeployRunSummarySchema = z.object({
  deployId: DeployIdSchema,
  projectId: z.string(),
  environmentKey: z.string(),
  kind: DeployRunKindSchema,
  strategy: DeployStrategySchema,
  serverId: z.string().nullable(),
  serverName: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  sha: sha.nullable(),
  commitSubject: z.string().nullable(),
  releaseId: z.string().nullable(),
  state: DeployRunStateSchema,
  startedAt: iso,
  finishedAt: iso.nullable(),
  failedStep: DeployStepIdSchema.nullable(),
  revertedTo: z.string().nullable(),
  live: z.boolean(),
  serverCount: z.number().int().min(1).max(DEPLOY_SERVERS_MAX).default(1),
  partial: z.boolean().default(false),
});

export const DeployRunServerStateSchema = z.enum([
  'pending',
  'preparing',
  'prepared',
  'preswitch',
  'waiting',
  'switching',
  'succeeded',
  'failed',
  'cancelled',
  'reverted',
]);

export const DeployRunServerSchema = z.object({
  serverId: z.string().nullable(),
  serverName: z.string(),
  migrate: z.boolean(),
  state: DeployRunServerStateSchema,
  releaseId: z.string().nullable(),
  previousReleaseId: z.string().nullable(),
  sha: sha.nullable(),
  failedStep: DeployStepIdSchema.nullable(),
  revertedTo: z.string().nullable(),
  live: z.boolean(),
  steps: z.array(DeployStepSchema).max(DEPLOY_PLAN_STEPS_MAX),
});

export const DeployRunSchema = z.object({
  ...DeployRunSummarySchema.shape,
  ref: z.string().nullable(),
  previousReleaseId: z.string().nullable(),
  approvalId: z.string().nullable(),
  steps: z.array(DeployStepSchema).max(DEPLOY_PLAN_STEPS_MAX),
  plan: DeployPlanSchema.nullable(),
  failedTail: utf8Text(DEPLOY_FAILED_TAIL_MAX_BYTES, 'A failed step tail').nullable(),
  error: SuiteErrorSchema.nullable(),
  servers: z
    .array(DeployRunServerSchema)
    .max(DEPLOY_SERVERS_MAX)
    .default(() => []),
});

export const DeployTimelineGateSchema = z.object({
  gate: z.string(),
  mode: ReleaseGateModeSchema,
  state: ReleaseGateStateSchema,
  overridden: z.boolean(),
  reason: z.string().max(500).nullable(),
});

export const DeployTimelineDataSchema = z.object({
  deployId: DeployIdSchema,
  kind: DeployRunKindSchema,
  strategy: DeployStrategySchema,
  server: z.string(),
  path: z.string(),
  branch: z.string().nullable(),
  sha: sha.nullable(),
  releaseId: z.string().nullable(),
  previousReleaseId: z.string().nullable(),
  migrations: z.object({ count, destructive: count }).nullable(),
  approvalId: z.string().nullable(),
  failedStep: DeployStepIdSchema.nullable(),
  revertedTo: z.string().nullable(),
  durationMs: count.nullable(),
  servers: z.array(z.string()).max(DEPLOY_SERVERS_MAX).optional(),
  gates: z.array(DeployTimelineGateSchema).max(DEPLOY_PLAN_GATES_MAX).optional(),
});
