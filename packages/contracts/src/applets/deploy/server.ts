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
  DeployRungInfoSchema,
  DeployStepStateSchema,
  DEPLOY_FAILED_TAIL_MAX_BYTES,
  DEPLOY_SERVER_REACHES_MAX,
  type DeployRungInfo,
  type DeployStepState,
} from './runs';

// Deploy Phase 2 plan §3.1–§3.5 and §5.6: the Server page. A read-only probe, the files {applet.deploy} manages with
// their drift, and change sets: every server change is shown exactly (file diffs, argv commands, packages), approved
// by its hash, and applied by a detached job on the Server that validates before any reload and restores the files on
// failure. No field carries a sudo password: privileged commands run as `sudo -n` or not at all.

// ── The probe ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** `sudoPassword`: sudo exists but asks for a password, which {brand} never does (change sets refuse `sudoRequired`). */
export const SERVER_PRIVILEGES = ['root', 'sudo', 'sudoPassword', 'none'] as const;
export type ServerPrivilege = (typeof SERVER_PRIVILEGES)[number];

/** The services the Server page installs from Ubuntu's archive. */
export const SERVER_SERVICE_IDS = ['mysql', 'mariadb', 'postgresql', 'redis'] as const;
export type ServerServiceId = (typeof SERVER_SERVICE_IDS)[number];

export interface ServerPhp {
  version: string; // '8.3'
  fpm: 'active' | 'inactive' | 'missing';
  cliDefault: boolean; // `php` on PATH is this version
}

export interface ServerService {
  id: ServerServiceId;
  installed: boolean;
  active: boolean;
  version: string | null;
}

/**
 * deploy.servers.probe: read-only, with no sudo except what root or passwordless sudo allows. `supported` is Ubuntu
 * 24.04 or Debian 12; `home` is the SSH user's, where job run folders live; each tool is its version, or null when it
 * isn't installed. Every text field is capped: it is the server's own output.
 */
export interface ServerProbe {
  os: { id: string; version: string; pretty: string } | null;
  supported: boolean;
  uptimeSeconds: number;
  load: [number, number, number];
  memory: { totalKb: number; availableKb: number };
  disk: { totalKb: number; freeKb: number };
  privilege: ServerPrivilege;
  home: string;
  php: ServerPhp[];
  services: ServerService[];
  tools: { nginx: string | null; supervisor: string | null; certbot: string | null; ufw: string | null };
  probedAt: string;
}

// ── Managed files and state ───────────────────────────────────────────────────────────────────────────────────────

/**
 * §3.2: `handEdited`, the header's hash isn't the live body's; `outOfDate`, the header matches but the project file
 * renders something else; `missing`, expected and absent; `foreign`, a file at a managed path with no header.
 */
export const MANAGED_DRIFTS = ['none', 'handEdited', 'outOfDate', 'missing', 'foreign'] as const;
export type ManagedDrift = (typeof MANAGED_DRIFTS)[number];

/** The areas a change request names. `keepLive` re-stamps a hand-edited file's header without changing its body. */
export const SERVER_AREAS = [
  'site',
  'tls',
  'php',
  'service',
  'workers',
  'cron',
  'firewall',
  'keepLive',
] as const;
export type ServerArea = (typeof SERVER_AREAS)[number];

/** The area whose change set rewrites a managed file: a site's nginx file and PHP-FPM pool are both `site`. */
export const MANAGED_FILE_AREAS = ['site', 'tls', 'workers', 'cron'] as const;
export type ManagedFileArea = (typeof MANAGED_FILE_AREAS)[number];

/**
 * A file at a managed path. `projectLabel` and `environmentKey` come from its header (for people; null without one):
 * the Project as its writer named it, so a teammate's Project shows even when this machine doesn't have it.
 */
export interface ManagedFile {
  path: string;
  area: ManagedFileArea;
  drift: ManagedDrift;
  projectLabel: string | null;
  environmentKey: string | null;
}

/** The Project environment a managed item belongs to, when it is one of this machine's. */
export interface ManagedEnvironment {
  projectId: string;
  environmentKey: string;
}

export interface ManagedSite {
  name: string; // `<exe>-<slug>`
  domains: string[];
  root: string;
  php: string | null;
  tls: boolean;
  enabled: boolean; // linked into sites-enabled
  environment: ManagedEnvironment | null;
}

export interface ManagedWorker {
  program: string; // `<exe>-<slug>-<name>`
  processes: number;
  running: number;
  environment: ManagedEnvironment | null;
}

export interface ManagedCron {
  path: string;
  scheduler: boolean; // Laravel's schedule:run every minute
  jobs: { schedule: string; command: string }[];
  environment: ManagedEnvironment | null;
}

export const FIREWALL_ACTIONS = ['allow', 'deny', 'limit'] as const;
export const FIREWALL_PROTOCOLS = ['tcp', 'udp', 'any'] as const;

/** One ufw rule (§3.5): `from` is 'any' or an IPv4 or IPv6 address or CIDR; `toPort` ends a port range. */
export interface FirewallRule {
  action: (typeof FIREWALL_ACTIONS)[number];
  port: number;
  toPort: number | null;
  proto: (typeof FIREWALL_PROTOCOLS)[number];
  from: string;
  comment: string;
}

export interface ServerFirewall {
  active: boolean;
  defaultIncoming: 'deny' | 'allow' | 'reject';
  rules: FirewallRule[];
}

/** From `certbot certificates`: names, domains and expiry only. No private key is read. */
export interface ServerCertificate {
  name: string;
  domains: string[];
  expiresAt: string;
}

/**
 * deploy.servers.state. `firewall` and `certificates` are null without root or passwordless sudo. `environments` are
 * this machine's Project environments linked to the Server, whose project files give `outOfDate` and `missing`.
 */
export interface ServerManagedState {
  files: ManagedFile[];
  sites: ManagedSite[];
  workers: ManagedWorker[];
  cron: ManagedCron[];
  firewall: ServerFirewall | null;
  certificates: ServerCertificate[] | null;
  environments: { projectId: string; environmentKey: string; projectName: string }[];
}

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
  | { area: 'firewall'; action: 'apply'; rules: FirewallRule[] }
  | { area: 'firewall'; action: 'enable' | 'disable' }
  | { area: 'keepLive'; path: string };

/** Every action a request names; a keepLive job's is `apply`. */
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

// ── Limits and helpers ───────────────────────────────────────────────────────────────────────────────────────────

export const SERVER_OPERATIONS_MAX = 200;
export const SERVER_ARGV_MAX = 64;
export const SERVER_ARG_MAX_BYTES = 4096;
/** A managed file's text, before or after, and its diff. */
export const SERVER_FILE_MAX_BYTES = 256 * 1024;
export const SERVER_JOBS_PAGE_MAX = 200;
export const FIREWALL_RULES_MAX = 100;
export const SERVER_JOB_OUTPUT_EVENT_MAX_BYTES = 64 * 1024;
export const SERVER_JOB_LOG_CHUNK_MAX_BYTES = 256 * 1024;

/** The folders {applet.deploy} writes managed files into (§3.4); the core also checks the `<exe>-` name. */
export const MANAGED_PATH_PATTERNS: readonly RegExp[] = [
  /^\/etc\/nginx\/sites-available\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/php\/\d+\.\d+\/fpm\/pool\.d\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/supervisor\/conf\.d\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/cron\.d\/[A-Za-z0-9_-]{1,120}$/, // Debian's cron ignores names with a `.`
  /^\/etc\/letsencrypt\/renewal-hooks\/deploy\/[A-Za-z0-9_-]{1,120}$/,
];

const isIPv4 = (value: string): boolean =>
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(value);

function isIPv6(value: string): boolean {
  let address = value;
  let words = 8;
  const lastColon = address.lastIndexOf(':');
  if (address.includes('.')) {
    if (!isIPv4(address.slice(lastColon + 1))) return false;
    address = `${address.slice(0, lastColon + 1)}0`; // the dotted quad counts as two words, one placeholder plus one
    words = 7;
  }
  const halves = address.split('::');
  if (halves.length > 2) return false;
  const groups = (half: string): string[] | null => {
    if (half === '') return [];
    const parts = half.split(':');
    return parts.every((part) => /^[0-9A-Fa-f]{1,4}$/.test(part)) ? parts : null;
  };
  const head = groups(halves[0] ?? '');
  const tail = halves.length === 2 ? groups(halves[1] ?? '') : [];
  if (head === null || tail === null) return false;
  const count = head.length + tail.length;
  return halves.length === 2 ? count < words : count === words;
}

/** An IPv4 or IPv6 address, with an optional prefix length: what ufw takes after `from`. */
export function isCidr(value: string): boolean {
  const [address = '', prefix, extra] = value.split('/');
  if (extra !== undefined) return false;
  const v4 = isIPv4(address);
  if (!v4 && !isIPv6(address)) return false;
  if (prefix === undefined) return true;
  if (!/^(?:0|[1-9]\d{0,2})$/.test(prefix)) return false;
  return Number(prefix) <= (v4 ? 32 : 128);
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const iso = z.string();
const count = z.number().int().nonnegative();
const text = (max: number) => z.string().max(max);
const id = z.string().min(1).max(256);
const PHP_VERSION = /^\d+\.\d+$/;
/** A user or group name inserted into a file or an `install -o`. */
const UNIX_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;
const ABSOLUTE_PATH = /^(?:\/[A-Za-z0-9._-]+)+$/;

const absolutePath = z
  .string()
  .max(1024)
  .regex(ABSOLUTE_PATH)
  .refine((path) => !path.split('/').some((part) => part === '.' || part === '..'), 'No . or .. segment');

export const ServerPrivilegeSchema = z.enum(SERVER_PRIVILEGES);
export const ServerServiceIdSchema = z.enum(SERVER_SERVICE_IDS);
export const ManagedDriftSchema = z.enum(MANAGED_DRIFTS);
export const ServerAreaSchema = z.enum(SERVER_AREAS);
export const ManagedFileAreaSchema = z.enum(MANAGED_FILE_AREAS);
export const ServerChangeActionSchema = z.enum(SERVER_CHANGE_ACTIONS);
export const ServerChangeWarningSchema = z.enum(SERVER_CHANGE_WARNINGS);
export const ServerJobStateSchema = z.enum(SERVER_JOB_STATES);
export const ServerJobStepIdSchema = z.enum(SERVER_JOB_STEP_IDS);

export const ManagedPathSchema = z
  .string()
  .refine((path) => MANAGED_PATH_PATTERNS.some((pattern) => pattern.test(path)), 'Not a managed path');

export const ServerPhpSchema = z.object({
  version: z.string().regex(PHP_VERSION),
  fpm: z.enum(['active', 'inactive', 'missing']),
  cliDefault: z.boolean(),
});

export const ServerServiceSchema = z.object({
  id: ServerServiceIdSchema,
  installed: z.boolean(),
  active: z.boolean(),
  version: text(64).nullable(),
});

const tool = text(64).nullable();

export const ServerProbeSchema = z.object({
  os: z.object({ id: text(64), version: text(64), pretty: text(256) }).nullable(),
  supported: z.boolean(),
  uptimeSeconds: count,
  load: z.tuple([z.number().nonnegative(), z.number().nonnegative(), z.number().nonnegative()]),
  memory: z.object({ totalKb: count, availableKb: count }),
  disk: z.object({ totalKb: count, freeKb: count }),
  privilege: ServerPrivilegeSchema,
  home: absolutePath,
  php: z.array(ServerPhpSchema).max(16),
  services: z.array(ServerServiceSchema).max(SERVER_SERVICE_IDS.length),
  tools: z.object({ nginx: tool, supervisor: tool, certbot: tool, ufw: tool }),
  probedAt: iso,
});

export const ManagedFileSchema = z.object({
  path: ManagedPathSchema,
  area: ManagedFileAreaSchema,
  drift: ManagedDriftSchema,
  projectLabel: text(200).nullable(),
  environmentKey: text(100).nullable(),
});

export const ManagedEnvironmentSchema = z.object({ projectId: z.string(), environmentKey: z.string() });

export const ManagedSiteSchema = z.object({
  name: text(200),
  domains: z.array(text(253)).max(100),
  root: text(1024),
  php: z.string().regex(PHP_VERSION).nullable(),
  tls: z.boolean(),
  enabled: z.boolean(),
  environment: ManagedEnvironmentSchema.nullable(),
});

export const ManagedWorkerSchema = z.object({
  program: text(200),
  processes: count,
  running: count,
  environment: ManagedEnvironmentSchema.nullable(),
});

export const ManagedCronSchema = z.object({
  path: ManagedPathSchema,
  scheduler: z.boolean(),
  jobs: z.array(z.object({ schedule: text(100), command: text(2000) })).max(100),
  environment: ManagedEnvironmentSchema.nullable(),
});

const port = z.number().int().min(1).max(65_535);

export const FirewallRuleSchema = z
  .strictObject({
    action: z.enum(FIREWALL_ACTIONS),
    port,
    toPort: port.nullable(),
    proto: z.enum(FIREWALL_PROTOCOLS),
    from: z
      .string()
      .refine((from) => from === 'any' || isCidr(from), "Must be 'any', an IP address or a CIDR"),
    comment: z.string().regex(/^[A-Za-z0-9 ._-]{0,64}$/, 'Letters, digits, spaces and . _ - only'),
  })
  .refine((rule) => rule.toPort === null || rule.toPort >= rule.port, {
    message: 'A range ends at or after its start',
    path: ['toPort'],
  })
  .refine((rule) => rule.toPort === null || rule.proto !== 'any', {
    message: 'A port range needs tcp or udp',
    path: ['proto'],
  });

export const ServerFirewallSchema = z.object({
  active: z.boolean(),
  defaultIncoming: z.enum(['deny', 'allow', 'reject']),
  rules: z.array(FirewallRuleSchema).max(FIREWALL_RULES_MAX),
});

export const ServerCertificateSchema = z.object({
  name: text(200),
  domains: z.array(text(253)).max(100),
  expiresAt: iso,
});

export const ServerManagedStateSchema = z.object({
  files: z.array(ManagedFileSchema).max(500),
  sites: z.array(ManagedSiteSchema).max(100),
  workers: z.array(ManagedWorkerSchema).max(200),
  cron: z.array(ManagedCronSchema).max(100),
  firewall: ServerFirewallSchema.nullable(),
  certificates: z.array(ServerCertificateSchema).max(100).nullable(),
  environments: z
    .array(z.object({ projectId: z.string(), environmentKey: z.string(), projectName: z.string() }))
    .max(100),
});

const projectEnvironment = { projectId: z.string(), environmentKey: EnvironmentKeySchema };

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
    }),
    z.strictObject({ area: z.literal('firewall'), action: z.enum(['enable', 'disable']) }),
  ]),
  z.strictObject({ area: z.literal('keepLive'), path: ManagedPathSchema }),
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
  changeSetId: id,
  serverId: z.string(),
  serverName: z.string(),
  request: ServerChangeRequestSchema,
  operations: z.array(ServerOperationSchema).max(SERVER_OPERATIONS_MAX),
  riskClass: RiskClassSchema,
  rung: DeployRungInfoSchema,
  context: ApprovalContextSchema,
  hash: Sha256HexSchema,
  serverReaches: z.array(text(255)).max(DEPLOY_SERVER_REACHES_MAX),
  warnings: z.array(ServerChangeWarningSchema),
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
