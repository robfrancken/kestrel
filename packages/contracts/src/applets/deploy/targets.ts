import { z } from 'zod';

import { DeployRungInfoSchema, type DeployRungInfo } from '#contracts/server-changes/operations';
import { utf8Text } from '#contracts/text';
import {
  DEPLOY_SERVERS_MAX,
  DeployEnvironmentSettingsSchema,
  type DeployEnvironmentSettings,
} from './recipe';
import {
  DeployIdSchema,
  DeployRunKindSchema,
  DeployRunSummarySchema,
  type DeployRunKind,
  type DeployRunSummary,
} from './runs';

// Deploy applet design §3.3, §3.7 and §3.8: a Project environment as a deploy target, the read-only checks, and what
// the server's metadata folder says (releases, the lock, and the team's history from every machine).

/** Why the environment can't be deployed yet (DEPLOY_TARGET_INVALID's `data.reason`), in the order they're checked. */
export const DEPLOY_TARGET_PROBLEMS = [
  'folderMissing', // the Project folder is gone
  'noRecipe', // the project file has no `deploy` key
  'invalidRecipe', // it does, and it doesn't validate
  'noSettings', // the recipe has no entry for this environment
  'noServer', // no shared/server link
  'severalServers', // Phase 1's refusal of more than one link; not reported once WP 15.9 deploys to several
  // Deploy Phase 2 plan §3.7, with the environment's `servers` list: a listed host has no linked Server, or a linked
  // Server isn't listed. A teammate who linked only some of the Servers can't deploy a mixed fleet.
  'serverMissing',
  'serverNotListed',
  // Review of #147: main hasn't approved this exact command list for this environment on this machine (or the recipe
  // changed since). deploy.recipe.approve asks; nothing in the recipe runs on the server before that.
  'recipeNotApproved',
] as const;

export type DeployTargetProblem = (typeof DEPLOY_TARGET_PROBLEMS)[number];

/** One of the environment's linked Servers (deploy Phase 2 plan §3.7). */
export interface DeployTargetServer {
  id: string;
  name: string;
  host: string;
  migrate: boolean; // the Server that runs migrations
}

/** A Project environment as {applet.deploy} shows it in the sidebar. */
export interface DeployTarget {
  environmentKey: string;
  settings: DeployEnvironmentSettings | null; // null without a valid recipe entry
  server: { id: string; name: string } | null; // the only linked Server, or the migrate one
  servers: DeployTargetServer[]; // every linked Server, the migrate one first; [] before WP 15.9
  problem: DeployTargetProblem | null;
  rung: DeployRungInfo; // the effective `deploy` rung
  lastRun: DeployRunSummary | null;
}

export const DEPLOY_CHECK_IDS = [
  'ssh',
  'bash',
  'git',
  'repository', // git ls-remote, run on the server
  'path',
  'layout',
  'env', // shared/.env exists (test -f); never read
  'php',
  'composer',
  'curl',
  'disk',
  'lock',
  'current',
] as const;

export type DeployCheckId = (typeof DEPLOY_CHECK_IDS)[number];

export type DeployCheckStatus = 'ok' | 'warn' | 'fail';

export type DeployLockState = 'preparing' | 'prepared' | 'activating';

/**
 * The server lock's owner (`<meta>/lock/owner.json`, §3.7). `by` is the deploying machine's git user.name, else its OS
 * user name (D12). `breakable`: the owner process is gone, or it's a prepared deploy older than 30 minutes.
 */
export interface DeployLock {
  deployId: string;
  by: string;
  state: DeployLockState;
  since: string;
  breakable: boolean;
}

/**
 * One read-only check (§3.8). `detail` holds facts from the server (a version, free space), at most
 * DEPLOY_CHECK_DETAIL_MAX_BYTES and passed through the core's redactor; it is the server's own text, so it may still
 * hold a secret: never log it. `hint` is a short fix. beyond spec §3.8: the `lock` check carries the lock when one is
 * held, for Break lock….
 */
export interface DeployCheck {
  id: DeployCheckId;
  status: DeployCheckStatus;
  detail: string;
  hint: string | null;
  lock?: DeployLock;
}

/** A release folder on the server, with its metadata when {applet.deploy} wrote it (`releases/<id>.json`, §3.3). */
export interface DeployRelease {
  releaseId: string;
  sha: string | null;
  branch: string | null;
  deployId: string | null;
  by: string | null;
  preparedAt: string | null;
  activatedAt: string | null;
  migrationsRan: number; // migrations its deploy ran: rolling back the code doesn't undo them
  current: boolean;
}

export type DeployHistoryOutcome = 'succeeded' | 'failed' | 'cancelled';

/** One line of the server's history.jsonl: a finished run from any machine. */
export interface DeployHistoryEntry {
  deployId: string;
  kind: DeployRunKind;
  releaseId: string | null;
  sha: string | null;
  branch: string | null;
  by: string;
  startedAt: string;
  finishedAt: string;
  outcome: DeployHistoryOutcome;
}

export const DEPLOY_HISTORY_MAX = 200;
/** Release folders deploy.releases.list returns; a path with more (made by hand) reports `truncated`. */
export const DEPLOY_RELEASES_MAX = 200;
export const DEPLOY_CHECK_DETAIL_MAX_BYTES = 4096;

export const DeployTargetProblemSchema = z.enum(DEPLOY_TARGET_PROBLEMS);

export const DeployTargetServerSchema = z.object({
  id: z.string(),
  name: z.string(),
  host: z.string(),
  migrate: z.boolean(),
});

export const DeployTargetSchema = z.object({
  environmentKey: z.string(),
  settings: DeployEnvironmentSettingsSchema.nullable(),
  server: z.object({ id: z.string(), name: z.string() }).nullable(),
  servers: z
    .array(DeployTargetServerSchema)
    .max(DEPLOY_SERVERS_MAX)
    .default(() => []),
  problem: DeployTargetProblemSchema.nullable(),
  rung: DeployRungInfoSchema,
  lastRun: DeployRunSummarySchema.nullable(),
});

export const DeployCheckIdSchema = z.enum(DEPLOY_CHECK_IDS);
export const DeployCheckStatusSchema = z.enum(['ok', 'warn', 'fail']);
export const DeployLockStateSchema = z.enum(['preparing', 'prepared', 'activating']);

export const DeployLockSchema = z.object({
  deployId: DeployIdSchema,
  by: z.string(),
  state: DeployLockStateSchema,
  since: z.string(),
  breakable: z.boolean(),
});

export const DeployCheckSchema = z.object({
  id: DeployCheckIdSchema,
  status: DeployCheckStatusSchema,
  detail: utf8Text(DEPLOY_CHECK_DETAIL_MAX_BYTES, 'A check detail'),
  hint: z.string().max(4096).nullable(),
  lock: DeployLockSchema.optional(),
});

export const DeployReleaseSchema = z.object({
  releaseId: z.string(),
  sha: z.string().nullable(),
  branch: z.string().nullable(),
  deployId: z.string().nullable(),
  by: z.string().nullable(),
  preparedAt: z.string().nullable(),
  activatedAt: z.string().nullable(),
  migrationsRan: z.number().int().nonnegative(),
  current: z.boolean(),
});

export const DeployHistoryOutcomeSchema = z.enum(['succeeded', 'failed', 'cancelled']);

export const DeployHistoryEntrySchema = z.object({
  deployId: z.string(),
  kind: DeployRunKindSchema,
  releaseId: z.string().nullable(),
  sha: z.string().nullable(),
  branch: z.string().nullable(),
  by: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  outcome: DeployHistoryOutcomeSchema,
});
