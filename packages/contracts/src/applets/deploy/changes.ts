import { z } from 'zod';

import { SuiteErrorSchema, type SuiteError } from '#contracts/errors';
import { EnvironmentKeySchema } from '#contracts/projects';
import {
  ApprovalContextSchema,
  RiskClassSchema,
  Sha256HexSchema,
  type ApprovalContext,
  type RiskClass,
} from '#contracts/protection';
import { hasControl, utf8Text } from '#contracts/text';
import {
  DeployIdSchema,
  DeployRecordIdSchema,
  DeployRungInfoSchema,
  DeployStepStateSchema,
  DEPLOY_FAILED_TAIL_MAX_BYTES,
  DEPLOY_SERVER_REACHES_MAX,
  type DeployRungInfo,
  type DeployStepState,
} from './runs';
import {
  BackupChangeRequestSchema,
  HeartbeatChangeRequestSchema,
  type BackupChangeRequest,
  type HeartbeatChangeRequest,
} from './backups';
import { MonitorAccessChangeRequestSchema, type MonitorAccessChangeRequest } from './monitor-access';
import { ProvisionStepRequestSchema, type ProvisionStepRequest } from './provision-profile';
import {
  FIREWALL_RULES_MAX,
  FirewallRuleSchema,
  ManagedDriftSchema,
  ManagedPathSchema,
  ServerServiceIdSchema,
  type FirewallRule,
  type ManagedDrift,
  type ServerServiceId,
} from './server';

// Deploy Phase 2 plan §3.1 and §5.6: server changes. Every change is shown exactly (file diffs, argv commands,
// packages), approved by its hash, and applied by a detached job on the Server that validates before any reload and
// restores the files on failure. No field carries a sudo password: privileged commands run as `sudo -n` or not at all.
// Deploy Phase 3 plan §3.4 and §5.3 (2.31.0): the `provision` area's steps, and a firewall `apply` that also turns ufw
// on, so a fresh server's rules and its switch are one guarded change set. Deploy Phase 4 plan §3.4 and §3.5 (2.36.0):
// the `backup` and `heartbeat` areas' timers (backups.ts); a heartbeat's request never holds its URL. Monitor applet
// design §4.8 (2.60.0): the `monitorAccess` area, the monitor applet's login and read helper (monitor-access.ts).

/**
 * The areas a change request names. `keepLive` re-stamps a hand-edited file's header without changing its body;
 * `provision` is a provisioning run's own steps (provision-profile.ts).
 */
export const SERVER_AREAS = [
  'site',
  'tls',
  'php',
  'service',
  'workers',
  'cron',
  'firewall',
  'keepLive',
  'provision',
  'backup',
  'heartbeat',
  'monitorAccess',
] as const;
export type ServerArea = (typeof SERVER_AREAS)[number];

// ── Change requests ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What the user asks for. Areas tied to a Project environment render from its project file; server-level areas carry
 * their own values. Every request is strict: the guard, the validators and the revert have no switch.
 */
export type ServerChangeRequest =
  | { area: 'site'; projectId: string; environmentKey: string; action: 'apply' | 'remove' }
  | { area: 'tls'; projectId: string; environmentKey: string; action: 'issue' | 'remove'; email?: string }
  | { area: 'php'; version: string; action: 'install' | 'remove' | 'cliDefault' }
  | { area: 'service'; service: ServerServiceId; action: 'install' | 'remove' | 'start' | 'stop' | 'restart' }
  | { area: 'workers'; projectId: string; environmentKey: string; action: 'apply' | 'remove' | 'restart' }
  | { area: 'cron'; projectId: string; environmentKey: string; action: 'apply' | 'remove' }
  | { area: 'firewall'; action: 'apply'; rules: FirewallRule[]; enable?: boolean }
  | { area: 'firewall'; action: 'enable' | 'disable' }
  | { area: 'keepLive'; path: string }
  | ProvisionStepRequest
  | BackupChangeRequest
  | HeartbeatChangeRequest
  | MonitorAccessChangeRequest;

/** Every action a request names; a keepLive or provision job's is `apply`. */
export const SERVER_CHANGE_ACTIONS = [
  'apply',
  'remove',
  'issue',
  'install',
  'cliDefault',
  'start',
  'stop',
  'restart',
  'enable',
  'disable',
] as const;
export type ServerChangeAction = (typeof SERVER_CHANGE_ACTIONS)[number];

// ── Change sets ──────────────────────────────────────────────────────────────────────────────────────────────────

export const SERVER_COMMAND_PURPOSES = [
  'validate',
  'reload',
  'install',
  'remove',
  'start',
  'stop',
  'restart',
  'enable',
  'link',
  'issue',
  'firewall',
  'other',
] as const;

/**
 * One step of a change set, exactly as it runs. `file`: `before` is the live text (null when new) and `beforeHash` its
 * SHA-256, which apply checks on the Server before writing; `after` is null when the file goes; `diff` is unified with
 * three lines of context. `command`: an argv, run as `sudo -n -- <argv>` when `sudo` (never a shell string under sudo).
 */
export type ServerOperation =
  | {
      kind: 'file';
      path: string;
      owner: string;
      group: string;
      mode: string; // '0644'
      before: string | null;
      beforeHash: string | null;
      after: string | null;
      diff: string;
      drift: ManagedDrift | null;
    }
  | { kind: 'command'; argv: string[]; sudo: boolean; why: (typeof SERVER_COMMAND_PURPOSES)[number] }
  | { kind: 'packages'; install: string[]; remove: string[]; sources: string[] };

export const SERVER_CHANGE_WARNINGS = [
  'handEditedOverwritten',
  'foreignFile',
  'packagesStay', // a revert never uninstalls
  'dataStays', // removing a service keeps its data
  'dnsNotHere',
  'acmeNeedsPort80',
  'appUserSudo', // the app's user has passwordless sudo: a bug in the app can run commands as root
  'sshRestricted', // the SSH rule allows only some sources: teammates elsewhere may lose access
  'firewallInactive',
  // 2.38.0 (deploy Phase 4 plan §3.4): the backup folder's disk has less free space than twice the last dump.
  'backupDiskLow',
] as const;
export type ServerChangeWarning = (typeof SERVER_CHANGE_WARNINGS)[number];

/**
 * What gets approved (§3.1). `hash` is SHA-256 of canonical JSON over the applet, the Server, the request, every field
 * of every operation, the risk class and `createdAt`; deploy.changes.apply must name it. It lives in core memory until
 * `expiresAt` (PREVIEW_TTL_MS). `context` is the Project environment when the request names one, else the Server's
 * own tag, so team floors apply. `serverReaches` lists the hosts the Server itself will contact (apt, the PPA, Let's
 * Encrypt). Config files hold no secret: `.env` is never a managed file.
 */
export interface ServerChangeSet {
  changeSetId: string;
  serverId: string;
  serverName: string;
  request: ServerChangeRequest;
  operations: ServerOperation[];
  riskClass: RiskClass;
  rung: DeployRungInfo;
  context: ApprovalContext;
  hash: string;
  serverReaches: string[];
  warnings: ServerChangeWarning[];
  createdAt: string;
  expiresAt: string;
}

// ── Jobs ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * `waitingGuard`: a firewall change applied, and the core is proving from a fresh connection that this machine still
 * reaches the Server before the timed revert fires. `detached`: the core lost the job; deploy.jobs.get re-attaches.
 */
export const SERVER_JOB_STATES = [
  'running',
  'waitingGuard',
  'succeeded',
  'failed',
  'reverted',
  'cancelled',
  'detached',
] as const;
export type ServerJobState = (typeof SERVER_JOB_STATES)[number];

/** §3.1's steps, in order; `revert` runs only after a failure or a cancel past `files`. */
export const SERVER_JOB_STEP_IDS = [
  'lock',
  'verify',
  'packages',
  'files',
  'validate',
  'commands',
  'reload',
  'revert',
  'guard',
  'unlock',
] as const;
export type ServerJobStepId = (typeof SERVER_JOB_STEP_IDS)[number];

export interface ServerJobStep {
  id: ServerJobStepId;
  state: DeployStepState;
  startedAt: string | null;
  durationMs: number | null;
  exitCode: number | null;
}

/** One line of the Server page's Activity. `projectId` and `environmentKey` are null for a server-level job. */
export interface ServerJobSummary {
  jobId: string;
  serverId: string;
  serverName: string;
  area: ServerArea;
  action: ServerChangeAction;
  projectId: string | null;
  environmentKey: string | null;
  state: ServerJobState;
  startedAt: string;
  finishedAt: string | null;
  failedStep: ServerJobStepId | null;
  reverted: boolean;
}

/**
 * A whole job (deploy.jobs.get). `failedTail` is the failed step's last lines, redacted by the core; it is the
 * server's own output, so show it, never log it. `guardDeadline` is when a firewall change's timed revert fires.
 */
export interface ServerJob extends ServerJobSummary {
  steps: ServerJobStep[];
  changeSet: ServerChangeSet;
  error: SuiteError | null;
  failedTail: string | null;
  guardDeadline: string | null;
}

/** `data` of a `serverChange` timeline entry: what changed and how it ended, never the files' contents. */
export interface ServerChangeTimelineData {
  jobId: string;
  server: string;
  area: ServerArea;
  action: ServerChangeAction;
  files: string[];
  outcome: 'succeeded' | 'failed' | 'reverted' | 'cancelled';
}

// ── Limits ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const SERVER_OPERATIONS_MAX = 200;
export const SERVER_ARGV_MAX = 64;
export const SERVER_ARG_MAX_BYTES = 4096;
/** A managed file's text, before or after, and its diff. */
export const SERVER_FILE_MAX_BYTES = 256 * 1024;
export const SERVER_JOBS_PAGE_MAX = 200;
export const SERVER_JOB_OUTPUT_EVENT_MAX_BYTES = 64 * 1024;
export const SERVER_JOB_LOG_CHUNK_MAX_BYTES = 256 * 1024;

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const iso = z.string();
const count = z.number().int().nonnegative();
const text = (max: number) => z.string().max(max);
const PHP_VERSION = /^\d{1,2}\.\d{1,2}$/;
/** A user or group name inserted into a file or an `install -o`. */
const UNIX_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;

export const ServerAreaSchema = z.enum(SERVER_AREAS);
export const ServerChangeActionSchema = z.enum(SERVER_CHANGE_ACTIONS);
export const ServerChangeWarningSchema = z.enum(SERVER_CHANGE_WARNINGS);
export const ServerJobStateSchema = z.enum(SERVER_JOB_STATES);
export const ServerJobStepIdSchema = z.enum(SERVER_JOB_STEP_IDS);

const projectEnvironment = { projectId: DeployRecordIdSchema, environmentKey: EnvironmentKeySchema };

export const ServerChangeRequestSchema = z.discriminatedUnion('area', [
  z.strictObject({ area: z.literal('site'), ...projectEnvironment, action: z.enum(['apply', 'remove']) }),
  z.strictObject({
    area: z.literal('tls'),
    ...projectEnvironment,
    action: z.enum(['issue', 'remove']),
    email: z.email().max(254).optional(), // never stored by {brand}
  }),
  z.strictObject({
    area: z.literal('php'),
    version: z.string().regex(PHP_VERSION, "Must be a PHP version such as '8.3'"),
    action: z.enum(['install', 'remove', 'cliDefault']),
  }),
  z.strictObject({
    area: z.literal('service'),
    service: ServerServiceIdSchema,
    action: z.enum(['install', 'remove', 'start', 'stop', 'restart']),
  }),
  z.strictObject({
    area: z.literal('workers'),
    ...projectEnvironment,
    action: z.enum(['apply', 'remove', 'restart']),
  }),
  z.strictObject({ area: z.literal('cron'), ...projectEnvironment, action: z.enum(['apply', 'remove']) }),
  z.discriminatedUnion('action', [
    z.strictObject({
      area: z.literal('firewall'),
      action: z.literal('apply'),
      rules: z.array(FirewallRuleSchema).max(FIREWALL_RULES_MAX),
      enable: z.boolean().optional(), // turn ufw on once the rules are in, under the same guard
    }),
    z.strictObject({ area: z.literal('firewall'), action: z.enum(['enable', 'disable']) }),
  ]),
  z.strictObject({ area: z.literal('keepLive'), path: ManagedPathSchema }),
  ProvisionStepRequestSchema,
  BackupChangeRequestSchema,
  HeartbeatChangeRequestSchema,
  MonitorAccessChangeRequestSchema,
]);

const fileText = utf8Text(SERVER_FILE_MAX_BYTES, 'A managed file');

export const ServerOperationSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('file'),
    path: ManagedPathSchema,
    owner: z.string().regex(UNIX_NAME),
    group: z.string().regex(UNIX_NAME),
    mode: z.string().regex(/^0[0-7]{3}$/),
    before: fileText.nullable(),
    beforeHash: Sha256HexSchema.nullable(),
    after: fileText.nullable(),
    diff: utf8Text(SERVER_FILE_MAX_BYTES, 'A diff'),
    drift: ManagedDriftSchema.nullable(),
  }),
  z.object({
    kind: z.literal('command'),
    argv: z
      .array(
        utf8Text(SERVER_ARG_MAX_BYTES, 'An argument').refine(
          (arg) => !hasControl(arg),
          'An argument may not contain control characters',
        ),
      )
      .min(1)
      .max(SERVER_ARGV_MAX),
    sudo: z.boolean(),
    why: z.enum(SERVER_COMMAND_PURPOSES),
  }),
  z.object({
    kind: z.literal('packages'),
    install: z.array(z.string().regex(/^[a-z0-9][a-z0-9+.-]{1,62}$/)).max(100),
    remove: z.array(z.string().regex(/^[a-z0-9][a-z0-9+.-]{1,62}$/)).max(100),
    sources: z.array(z.string().regex(/^ppa:[a-z0-9][a-z0-9.-]*\/[a-z0-9][a-z0-9.+-]*$/)).max(10),
  }),
]);

export const ServerChangeSetSchema = z.object({
  changeSetId: DeployRecordIdSchema,
  serverId: z.string(),
  serverName: z.string(),
  request: ServerChangeRequestSchema,
  operations: z.array(ServerOperationSchema).max(SERVER_OPERATIONS_MAX),
  riskClass: RiskClassSchema,
  rung: DeployRungInfoSchema,
  context: ApprovalContextSchema,
  hash: Sha256HexSchema,
  serverReaches: z.array(text(255)).max(DEPLOY_SERVER_REACHES_MAX),
  warnings: z.array(ServerChangeWarningSchema).max(SERVER_CHANGE_WARNINGS.length),
  createdAt: iso,
  expiresAt: iso,
});

export const ServerJobStepSchema = z.object({
  id: ServerJobStepIdSchema,
  state: DeployStepStateSchema,
  startedAt: iso.nullable(),
  durationMs: count.nullable(),
  exitCode: z.number().int().nullable(),
});

/** A job id names its run folder on the Server, as a deploy id does. */
export const ServerJobIdSchema = DeployIdSchema;

export const ServerJobSummarySchema = z.object({
  jobId: ServerJobIdSchema,
  serverId: z.string(),
  serverName: z.string(),
  area: ServerAreaSchema,
  action: ServerChangeActionSchema,
  projectId: z.string().nullable(),
  environmentKey: z.string().nullable(),
  state: ServerJobStateSchema,
  startedAt: iso,
  finishedAt: iso.nullable(),
  failedStep: ServerJobStepIdSchema.nullable(),
  reverted: z.boolean(),
});

export const ServerJobSchema = z.object({
  ...ServerJobSummarySchema.shape,
  steps: z.array(ServerJobStepSchema).max(SERVER_JOB_STEP_IDS.length),
  changeSet: ServerChangeSetSchema,
  error: SuiteErrorSchema.nullable(),
  failedTail: utf8Text(DEPLOY_FAILED_TAIL_MAX_BYTES, 'A failed step tail').nullable(),
  guardDeadline: iso.nullable(),
});

export const ServerChangeTimelineDataSchema = z.object({
  jobId: ServerJobIdSchema,
  server: z.string(),
  area: ServerAreaSchema,
  action: ServerChangeActionSchema,
  files: z.array(z.string().max(1024)).max(SERVER_OPERATIONS_MAX),
  outcome: z.enum(['succeeded', 'failed', 'reverted', 'cancelled']),
});
