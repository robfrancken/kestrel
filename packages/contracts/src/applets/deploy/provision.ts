import { z } from 'zod';

import { SuiteErrorSchema, type SuiteError } from '#contracts/errors';
import { EnvironmentKeySchema } from '#contracts/projects';
import { ApprovalContextSchema, Sha256HexSchema, type ApprovalContext } from '#contracts/protection';
import { DeployRungInfoSchema, type DeployRungInfo } from '#contracts/server-changes/operations';
import { utf8Text } from '#contracts/text';
import { ServerChangeSetSchema, ServerJobIdSchema, type ServerChangeSet } from './changes';
import { DeploySshFingerprintSchema } from './env';
import {
  PROVISION_KEY_MAX_BYTES,
  ProvisionProfileSchema,
  SshPublicKeyLineSchema,
  type ProvisionProfile,
} from './provision-profile';
import { DEPLOY_SERVER_REACHES_MAX, DeployIdSchema, DeployRecordIdSchema } from './runs';

// Deploy Phase 3 plan §3.1–§3.3 and §5.2 (2.31.0): provisioning a fresh Ubuntu 24.04 or 26.04 server. The check is
// read-only. The plan lists every module with what its check found and the exact change sets it would apply (Phase 2
// change sets: files, argv commands, packages), and one `provision` approval covers the plan's hash. The run then
// applies one job per change set, in module order; before each, the core plans that change set again and runs it
// only if its operations are the ones approved. No field carries a password or a private key.

/**
 * The modules, in the order a run applies them (§3.4). `monitorAccess` (monitor applet design §4.8, MON-29, 2.59.0): a
 * key-only monitor login with read groups and a narrow sudoers file for one read helper, on when the profile's
 * `monitorAccess` is (2.60.0), and planned as the `monitorAccess` area's `install`. WP 16.14 builds it; until then a
 * plan leaves it out, and refuses a profile that turns it on.
 */
export const PROVISION_MODULES = [
  'base',
  'user',
  'ssh',
  'swap',
  'time',
  'firewall',
  'nginx',
  'php',
  'composer',
  'node',
  'database',
  'redis',
  'supervisor',
  'certbot',
  'unattendedUpgrades',
  'fail2ban',
  'monitorAccess',
  'profile',
] as const;
export type ProvisionModuleId = (typeof PROVISION_MODULES)[number];

/** What the check needs before anything is planned (§3.1). */
export const PROVISION_PRECONDITIONS = ['os', 'systemd', 'apt', 'privilege', 'login'] as const;
export type ProvisionPreconditionId = (typeof PROVISION_PRECONDITIONS)[number];

/**
 * `deployUserSudo`: an existing deploy user can run anything as root; `sshdMatchBlocks`: a Match block can turn
 * password login back on for some connections; `passwordLoginOff`: password login goes for every user, not only the
 * deploy user; `rootKeyLoginStays`: root still logs in by key; `profileUnreadable`: the Server's provision.conf isn't a
 * profile this version reads, so the form starts from the suggestion.
 */
export const PROVISION_WARNINGS = [
  'deployUserSudo',
  'sshdMatchBlocks',
  'passwordLoginOff',
  'rootKeyLoginStays',
  'profileUnreadable',
] as const;
export type ProvisionWarning = (typeof PROVISION_WARNINGS)[number];

/** `off`: the profile turns it off; `done`: its check found everything in place; `apply`: it has change sets. */
export const PROVISION_PLAN_MODULE_STATES = ['done', 'off', 'apply'] as const;

/**
 * A run's state: `waitingGuard` while an sshd or firewall change waits for fresh sessions to prove it; `detached` once
 * this core lost the run (a restart), or followed its job again from a read and saw it end: the run then waits there
 * for deploy.provision.resume, since nothing but an explicit Continue starts its next job (review of #315).
 */
export const PROVISION_RUN_STATES = [
  'running',
  'waitingGuard',
  'succeeded',
  'failed',
  'cancelled',
  'detached',
] as const;
export type ProvisionRunState = (typeof PROVISION_RUN_STATES)[number];

/**
 * A module's state in a run. `skipped`: planned again before its job, it was already in place; `stopped`: the run
 * ended before it (an earlier module failed, or its change set differed from the one approved).
 */
export const PROVISION_RUN_MODULE_STATES = [
  'done',
  'off',
  'pending',
  'running',
  'waitingGuard',
  'succeeded',
  'skipped',
  'failed',
  'reverted',
  'cancelled',
  'stopped',
] as const;
export type ProvisionRunModuleState = (typeof PROVISION_RUN_MODULE_STATES)[number];

export const PROVISION_LOGIN_KEYS_MAX = 50;
export const PROVISION_MODULE_CHANGE_SETS_MAX = 6;
/** A module's jobs in one run: each change set once, and again after each resume, the newest kept. */
export const PROVISION_RUN_JOB_IDS_MAX = 2 * PROVISION_MODULE_CHANGE_SETS_MAX;
export const PROVISION_RUNS_PAGE_MAX = 50;
export const PROVISION_FOUND_MAX_LENGTH = 256;

// ── The check ───────────────────────────────────────────────────────────────────────────────────────────────────

export interface ProvisionPrecondition {
  id: ProvisionPreconditionId;
  status: 'ok' | 'fail';
  detail: string;
  /** How to fix a failure; null when it is ok. */
  hint: string | null;
}

/**
 * One line of the provisioning login's `~/.ssh/authorized_keys`, its fingerprint computed by the core. `offered`: it
 * can be authorised for the deploy user as it is; a line with options, or a weak or unknown key, isn't, and its
 * `line` is null.
 */
export interface ProvisionLoginKey {
  type: string;
  fingerprint: string;
  comment: string;
  offered: boolean;
  line: string | null;
}

/** What the check read, for the form; each is null when the Server didn't say. */
export interface ProvisionFacts {
  memoryKb: number;
  swapKb: number;
  rootFs: string | null;
  timezone: string | null;
  ntp: boolean | null;
  /** The port sshd answered this session on, from `$SSH_CONNECTION`. */
  sshPort: number | null;
}

/**
 * deploy.provision.check: read-only. `profile` is what the Server's `/etc/<exe>/provision.conf` says the last
 * complete run applied (null without one); `suggested` fills the form when there is none.
 */
export interface ProvisionCheck {
  serverId: string;
  preconditions: ProvisionPrecondition[];
  loginKeys: ProvisionLoginKey[];
  profile: ProvisionProfile | null;
  suggested: ProvisionProfile;
  facts: ProvisionFacts;
  warnings: ProvisionWarning[];
}

// ── The plan ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A Project environment linked to the Server, or to another record of the same machine: team floors then apply. */
export interface ProvisionContext {
  projectId: string;
  environmentKey: string;
}

export interface ProvisionModulePlan {
  id: ProvisionModuleId;
  state: (typeof PROVISION_PLAN_MODULE_STATES)[number];
  /** What its check found, in a few words ('nginx 1.24 installed'); '' for a module the profile turns off. */
  found: string;
  /** In the order the run applies them; empty unless `apply`. */
  changeSets: ServerChangeSet[];
}

/**
 * What gets approved. `hash` covers the profile, the context and every change set's request and operations;
 * deploy.provision.apply must name it. The rung is `provision`'s for the context, raised to the highest rung of any
 * change set in the plan. The plan lives until `expiresAt` (PREVIEW_TTL_MS); the run doesn't depend on it after.
 */
export interface ProvisionPlan {
  planId: string;
  serverId: string;
  serverName: string;
  profile: ProvisionProfile;
  modules: ProvisionModulePlan[];
  riskClass: 'provision';
  rung: DeployRungInfo;
  context: ApprovalContext;
  hash: string;
  serverReaches: string[];
  warnings: ProvisionWarning[];
  createdAt: string;
  expiresAt: string;
}

// ── The run ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** One line of the Server page's provisioning history. `projectId` and `environmentKey` name the plan's context. */
export interface ProvisionRunSummary {
  provisionId: string;
  serverId: string;
  serverName: string;
  projectId: string | null;
  environmentKey: string | null;
  state: ProvisionRunState;
  currentModule: ProvisionModuleId | null;
  startedAt: string;
  finishedAt: string | null;
  failedModule: ProvisionModuleId | null;
}

/** A module in a run: each of its change sets is an ordinary server job (deploy.jobs.get), the newest last. */
export interface ProvisionRunModule {
  id: ProvisionModuleId;
  state: ProvisionRunModuleState;
  jobIds: string[];
}

export interface ProvisionRun extends ProvisionRunSummary {
  profile: ProvisionProfile;
  modules: ProvisionRunModule[];
  error: SuiteError | null;
}

/** `data` of a `provision` timeline entry, for a run started from a Project: names only. */
export interface ProvisionTimelineData {
  provisionId: string;
  server: string;
  /** The modules that applied changes. */
  modules: ProvisionModuleId[];
  outcome: 'succeeded' | 'failed' | 'cancelled';
  durationMs: number;
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const iso = z.string();
const count = z.number().int().nonnegative();
const text = (max: number) => z.string().max(max);
const port = z.number().int().min(1).max(65_535);

/** A run id names nothing on the Server, but stays one path segment, as a deploy id does. */
export const ProvisionIdSchema = DeployIdSchema;
export const ProvisionModuleIdSchema = z.enum(PROVISION_MODULES);
export const ProvisionWarningSchema = z.enum(PROVISION_WARNINGS);
export const ProvisionRunStateSchema = z.enum(PROVISION_RUN_STATES);
export const ProvisionRunModuleStateSchema = z.enum(PROVISION_RUN_MODULE_STATES);

const warnings = z.array(ProvisionWarningSchema).max(PROVISION_WARNINGS.length);

export const ProvisionPreconditionSchema = z.object({
  id: z.enum(PROVISION_PRECONDITIONS),
  status: z.enum(['ok', 'fail']),
  detail: text(512),
  hint: text(512).nullable(),
});

export const ProvisionLoginKeySchema = z.object({
  type: text(64),
  fingerprint: DeploySshFingerprintSchema,
  comment: utf8Text(PROVISION_KEY_MAX_BYTES, 'A key comment'),
  offered: z.boolean(),
  line: SshPublicKeyLineSchema.nullable(),
});

export const ProvisionFactsSchema = z.object({
  memoryKb: count,
  swapKb: count,
  rootFs: text(32).nullable(),
  timezone: text(64).nullable(),
  ntp: z.boolean().nullable(),
  sshPort: port.nullable(),
});

export const ProvisionCheckSchema = z.object({
  serverId: DeployRecordIdSchema,
  preconditions: z.array(ProvisionPreconditionSchema).max(PROVISION_PRECONDITIONS.length),
  loginKeys: z.array(ProvisionLoginKeySchema).max(PROVISION_LOGIN_KEYS_MAX),
  profile: ProvisionProfileSchema.nullable(),
  suggested: ProvisionProfileSchema,
  facts: ProvisionFactsSchema,
  warnings,
});

export const ProvisionContextSchema = z.strictObject({
  projectId: DeployRecordIdSchema,
  environmentKey: EnvironmentKeySchema,
});

export const ProvisionModulePlanSchema = z.object({
  id: ProvisionModuleIdSchema,
  state: z.enum(PROVISION_PLAN_MODULE_STATES),
  found: text(PROVISION_FOUND_MAX_LENGTH),
  changeSets: z.array(ServerChangeSetSchema).max(PROVISION_MODULE_CHANGE_SETS_MAX),
});

export const ProvisionPlanSchema = z.object({
  planId: DeployRecordIdSchema,
  serverId: DeployRecordIdSchema,
  serverName: z.string(),
  profile: ProvisionProfileSchema,
  modules: z.array(ProvisionModulePlanSchema).max(PROVISION_MODULES.length),
  riskClass: z.literal('provision'),
  rung: DeployRungInfoSchema,
  context: ApprovalContextSchema,
  hash: Sha256HexSchema,
  serverReaches: z.array(text(255)).max(DEPLOY_SERVER_REACHES_MAX),
  warnings,
  createdAt: iso,
  expiresAt: iso,
});

export const ProvisionRunSummarySchema = z.object({
  provisionId: ProvisionIdSchema,
  serverId: DeployRecordIdSchema,
  serverName: z.string(),
  projectId: z.string().nullable(),
  environmentKey: z.string().nullable(),
  state: ProvisionRunStateSchema,
  currentModule: ProvisionModuleIdSchema.nullable(),
  startedAt: iso,
  finishedAt: iso.nullable(),
  failedModule: ProvisionModuleIdSchema.nullable(),
});

export const ProvisionRunModuleSchema = z.object({
  id: ProvisionModuleIdSchema,
  state: ProvisionRunModuleStateSchema,
  jobIds: z.array(ServerJobIdSchema).max(PROVISION_RUN_JOB_IDS_MAX),
});

export const ProvisionRunSchema = z.object({
  ...ProvisionRunSummarySchema.shape,
  profile: ProvisionProfileSchema,
  modules: z.array(ProvisionRunModuleSchema).max(PROVISION_MODULES.length),
  error: SuiteErrorSchema.nullable(),
});

export const ProvisionTimelineDataSchema = z.object({
  provisionId: ProvisionIdSchema,
  server: z.string(),
  modules: z.array(ProvisionModuleIdSchema).max(PROVISION_MODULES.length),
  outcome: z.enum(['succeeded', 'failed', 'cancelled']),
  durationMs: count,
});
