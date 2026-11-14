import { z } from 'zod';

import { EnvironmentTagSchema, type EnvironmentTag } from '#contracts/connections';
import { SuiteErrorCodeSchema, type SuiteErrorCode } from '#contracts/errors';
import { EnvironmentKeySchema } from '#contracts/projects';

// Monitor applet design §4.13 (WP 16.1, Phase 1): the watched Servers. Watching is opt-in and per computer (MON-2):
// a Server saved for deploy is watched through `servers.open`, installs nothing and never prompts in the background
// (MON-3). Two Server records of one machine are watched once, through the login the user picks.

/** Every id in the namespace: 1–256 characters (§4.13). */
export const MonitorIdSchema = z.string().min(1).max(256);
/** An ISO 8601 time, as the core writes them. */
export const MonitorTimeSchema = z.string().min(1).max(64);
/** A server's name, a host, a unit, a mount or a package: short text for people. */
export const MonitorNameSchema = z.string().max(256);

/** The overview's at-a-glance state; `needsSignIn` and `hostKeyChanged` stop background checks until the user acts. */
export const MONITOR_SERVER_STATES = [
  'checking',
  'ok',
  'attention',
  'problem',
  'unreachable',
  'needsSignIn',
  'hostKeyChanged',
] as const;
export type MonitorServerState = (typeof MONITOR_SERVER_STATES)[number];
export const MonitorServerStateSchema = z.enum(MONITOR_SERVER_STATES);

/**
 * What a check reads: `access` (what the login can read), `cycle` (health, services, logs), `updates`, `discovery`;
 * Phase 2 (2.59.0) adds `scan` (inventory, vulnerabilities, hardening, certificates, end of life).
 */
export const MONITOR_CHECK_KINDS = ['access', 'cycle', 'updates', 'discovery', 'scan'] as const;
export type MonitorCheckKind = (typeof MONITOR_CHECK_KINDS)[number];
export const MonitorCheckKindSchema = z.enum(MONITOR_CHECK_KINDS);

/** A server page's tabs (§5.3); Phase 2 (2.59.0) adds `security`. `monitor.openServer` opens one. */
export const MONITOR_SERVER_TABS = ['health', 'services', 'logs', 'errors', 'updates', 'security'] as const;
export type MonitorServerTab = (typeof MONITOR_SERVER_TABS)[number];

/**
 * What the login can't read, each with its fix named on the page (MON-18). 2.62.0: `needrestartOld`, needrestart below
 * 3.8 without the distro's fix (CVE-2024-48990): it isn't run as root, so services on old libraries go unread; the fix
 * is upgrading needrestart.
 */
export const MONITOR_ACCESS_GAPS = [
  'admGroup',
  'journalGroup',
  'sudo',
  'docker',
  'supervisor',
  'appFiles',
  'envUnreadable',
  'needrestartOld',
] as const;
export type MonitorAccessGap = (typeof MONITOR_ACCESS_GAPS)[number];

/** Root reads: `root` (the login is root), `sudo` (passwordless), `sudoPassword` (never used: it would prompt), none. */
export const MONITOR_PRIVILEGES = ['root', 'sudo', 'sudoPassword', 'none'] as const;
export type MonitorPrivilege = (typeof MONITOR_PRIVILEGES)[number];

export const MONITOR_GAPS_MAX = 32;
export const MONITOR_AFFECTS_MAX = 64;

export interface MonitorAccess {
  login: string;
  privilege: MonitorPrivilege;
  groups: { adm: boolean; systemdJournal: boolean };
  helper: boolean; // Phase 2's read helper; false until then
  gaps: { gap: MonitorAccessGap; affects: string[] }[]; // the log source ids and checks each gap affects
  appUser: boolean; // the login owns a deploy path
}

export const MonitorAccessSchema = z.object({
  login: MonitorNameSchema,
  privilege: z.enum(MONITOR_PRIVILEGES),
  groups: z.object({ adm: z.boolean(), systemdJournal: z.boolean() }),
  helper: z.boolean(),
  gaps: z
    .array(
      z.object({
        gap: z.enum(MONITOR_ACCESS_GAPS),
        affects: z.array(MonitorIdSchema).max(MONITOR_AFFECTS_MAX),
      }),
    )
    .max(MONITOR_GAPS_MAX),
  appUser: z.boolean(),
});

/** A Server linked to a Project environment (integration design §3.5). */
export interface MonitorServerLink {
  projectId: string;
  environmentKey: string;
}

export const MONITOR_LINKS_MAX = 32;

/** The latest numbers; null before the first sample, or when the login can't read them. */
export interface MonitorLatest {
  cpuPct: number | null;
  memPct: number | null;
  diskPctMax: number | null;
  load1: number | null;
}

export interface MonitorCounts {
  alerts: number;
  servicesDown: number;
  errors24h: number;
  securityUpdates: number;
  rebootRequired: boolean;
  /** Phase 2 (2.59.0): open critical and high findings, ignored ones left out; absent while vulnerability data is off. */
  vulns?: { critical: number; high: number };
}

export interface MonitoredServer {
  serverId: string;
  name: string;
  host: string;
  environment: EnvironmentTag;
  links: MonitorServerLink[];
  state: MonitorServerState;
  lastCheckedAt: string | null;
  lastError: SuiteErrorCode | null;
  mutedUntil: string | null; // a time, 'forever', or null when not muted
  os: { id: string; version: string; pretty: string } | null;
  kernel: string | null;
  uptimeSeconds: number | null;
  latest: MonitorLatest;
  counts: MonitorCounts;
  access: MonitorAccess;
}

const pct = z.number().min(0).max(100).nullable();
const count = z.number().int().nonnegative();

export const MonitorMutedUntilSchema = z.union([MonitorTimeSchema, z.literal('forever')]).nullable();

export const MonitoredServerSchema = z.object({
  serverId: MonitorIdSchema,
  name: MonitorNameSchema,
  host: MonitorNameSchema,
  environment: EnvironmentTagSchema,
  links: z
    .array(z.object({ projectId: MonitorIdSchema, environmentKey: EnvironmentKeySchema }))
    .max(MONITOR_LINKS_MAX),
  state: MonitorServerStateSchema,
  lastCheckedAt: MonitorTimeSchema.nullable(),
  lastError: SuiteErrorCodeSchema.nullable(),
  mutedUntil: MonitorMutedUntilSchema,
  os: z.object({ id: MonitorNameSchema, version: MonitorNameSchema, pretty: MonitorNameSchema }).nullable(),
  kernel: MonitorNameSchema.nullable(),
  uptimeSeconds: count.nullable(),
  latest: z.object({
    cpuPct: pct,
    memPct: pct,
    diskPctMax: pct,
    load1: z.number().nonnegative().nullable(),
  }),
  counts: z.object({
    alerts: count,
    servicesDown: count,
    errors24h: count,
    securityUpdates: count,
    rebootRequired: z.boolean(),
    vulns: z.object({ critical: count, high: count }).optional(),
  }),
  access: MonitorAccessSchema,
});

export const MONITOR_DISKS_MAX = 32;
export const MONITOR_TOP_PROCESSES_MAX = 5;

export interface MonitorDisk {
  mount: string;
  type: string;
  sizeBytes: number;
  usedBytes: number;
  inodesPct: number | null;
  /**
   * Server observability (2.64.0): about how many days until the mount is full, from a line fitted to its last 7 days
   * of hourly use, shown when it is 30 or fewer; null when no forecast is good enough. Absent from a core before it.
   */
  fullInDays?: number | null;
}

/** A server's page: the overview's record and the facts behind its Health tab. Process names only, never arguments. */
export interface MonitorServerDetail extends MonitoredServer {
  facts: {
    cores: number;
    memoryBytes: number;
    virtualization: string | null;
    timeSynced: boolean | null;
    clockSkewSeconds: number | null;
  };
  disks: MonitorDisk[];
  topProcesses: { name: string; cpuPct: number; memPct: number }[];
}

export const MonitorServerDetailSchema = MonitoredServerSchema.extend({
  facts: z.object({
    cores: count,
    memoryBytes: count,
    virtualization: MonitorNameSchema.nullable(),
    timeSynced: z.boolean().nullable(),
    clockSkewSeconds: z.number().nullable(),
  }),
  disks: z
    .array(
      z.object({
        mount: z.string().max(4096),
        type: MonitorNameSchema,
        sizeBytes: count,
        usedBytes: count,
        inodesPct: pct,
        fullInDays: z.number().int().min(0).max(30).nullable().optional(),
      }),
    )
    .max(MONITOR_DISKS_MAX),
  topProcesses: z
    .array(
      z.object({
        name: MonitorNameSchema,
        cpuPct: z.number().nonnegative(),
        memPct: z.number().min(0).max(100),
      }),
    )
    .max(MONITOR_TOP_PROCESSES_MAX),
});

/** A saved Server not watched yet; `sameMachineAs` names a watched record of the same machine. */
export interface MonitorAvailableServer {
  serverId: string;
  name: string;
  host: string;
  sameMachineAs: string | null;
}

export const MonitorAvailableServerSchema = z.object({
  serverId: MonitorIdSchema,
  name: MonitorNameSchema,
  host: MonitorNameSchema,
  sameMachineAs: MonitorIdSchema.nullable(),
});

/** At most this many watched Servers, and saved ones listed as available. */
export const MONITOR_SERVERS_MAX = 500;

export interface MonitorServerList {
  watched: MonitoredServer[];
  available: MonitorAvailableServer[];
}

export const MonitorServerListSchema = z.object({
  watched: z.array(MonitoredServerSchema).max(MONITOR_SERVERS_MAX),
  available: z.array(MonitorAvailableServerSchema).max(MONITOR_SERVERS_MAX),
});

/**
 * `data.reason` of INVALID_INPUT from monitor.*: watching a Server whose machine is already watched through another
 * record (`data.serverId` names it); a login record of another machine; a log path that isn't absolute or is
 * unusual; a source that can't be removed (only added file sources can); a filter or range that doesn't fit. Phase 2
 * (2.59.0): a finding ignored for the team with no Project to write the project file's `monitor.ignore` to.
 */
export const MONITOR_REFUSALS = [
  'sameMachineWatched',
  'otherMachine',
  'unsafeLogPath',
  'notRemovable',
  'invalidRange',
  'noProject',
  // Phase 3 (2.61.0): plans through {applet.deploy}'s engine, which refuses them with these reasons too.
  'sudoRequired',
  'noApt',
  'serverLocked',
  'noUpdates',
  'updatesWouldRemove',
  'unitNotRestartable',
  'noRebootScheduled',
  'watcherNeedsAccess',
  'channelMissing',
  'sendmailMissing',
] as const;
export type MonitorRefusal = (typeof MONITOR_REFUSALS)[number];

export const MonitorRefusalDataSchema = z.object({
  reason: z.enum(MONITOR_REFUSALS),
  serverId: MonitorIdSchema.optional(),
});
export type MonitorRefusalData = z.output<typeof MonitorRefusalDataSchema>;
