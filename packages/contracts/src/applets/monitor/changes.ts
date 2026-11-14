import { z } from 'zod';

import { EnvironmentKeySchema } from '#contracts/projects';
import { ApprovalContextSchema, Sha256HexSchema, type ApprovalContext } from '#contracts/protection';
import {
  DeployRungInfoSchema,
  RPM_PACKAGE_PATTERN,
  SERVER_CHANGE_WARNINGS,
  SERVER_OPERATIONS_MAX,
  ServerChangeWarningSchema,
  ServerOperationSchema,
  type DeployRungInfo,
  type ServerChangeWarning,
  type ServerOperation,
} from '#contracts/server-changes/operations';
import { RESTART_UNIT_PATTERN, RESTART_UNITS_MAX } from '#contracts/server-changes/maintenance';
import { MonitorIdSchema, MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.9, MON-32–MON-34 (2.61.0; WPs 16.18 and 16.19 build them): applying security updates,
// rebooting and restarting services. {applet.monitor} asks {applet.deploy}'s engine through the core's server-changes
// seam: each is a change set, shown here exactly as it will run (its operations), approved by its hash at its rung
// (`provision` for updates and a reboot, typed on production; `execute` for a restart), and run as one of the
// engine's jobs, which deploy.openServer `{ serverId, jobId }` opens. Nothing is ever automatic.

export const MONITOR_CHANGE_AREAS = ['updates', 'reboot', 'restart', 'monitorWatcher'] as const;
export type MonitorChangeArea = (typeof MONITOR_CHANGE_AREAS)[number];

export const MONITOR_PLANNED_PACKAGES_MAX = 1000;
export const MONITOR_REBOOT_STOPS_MAX = 200;
export const MONITOR_REBOOT_SIBLINGS_MAX = 50;
export const MONITOR_SERVER_REACHES_MAX = 50;

/** A Debian version as apt pins it in `<name>=<version>`: dpkg's characters only. */
export const MONITOR_PINNED_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.+~:-]{0,127}$/;

/** 2.70.0: an RPM's `[epoch:]version-release`, as dnf pins it in a NEVRA: rpm's characters only, one `-`. */
export const MONITOR_RPM_VERSION_PATTERN = /^(?:\d{1,10}:)?[A-Za-z0-9._+~^]{1,64}-[A-Za-z0-9._+~^]{1,64}$/;

/** 2.70.0: an RPM's architecture (`x86_64`, `noarch`). */
export const MONITOR_RPM_ARCH_PATTERN = /^[A-Za-z0-9_]{1,32}$/;

/**
 * One package an `updates` plan installs, at the exact version its simulation found (an `Inst` line). `from` is null
 * for a dependency that comes in new; `security` is true when the version comes from a security pocket. 2.70.0: on
 * the RHEL family, the versions are RPM's and `arch` is the package's architecture, so the plan pins its NEVRA
 * (`name-[epoch:]version-release.arch`); absent with apt.
 */
export interface MonitorPlannedPackage {
  name: string;
  from: string | null;
  to: string;
  security: boolean;
  arch?: string | null;
}

/**
 * What each area's plan adds to its operations:
 * - `updates`: the packages and versions, and when the plan refreshed apt's lists (the cache refresh it names);
 * - `reboot`: the services that will stop, the Project environments the server serves, the other Servers of those
 *   environments (reboot them one at a time), and the kernel it should come back with;
 * - `restart`: the units;
 * - `monitorWatcher`: what the change does (watcher.ts).
 */
export type MonitorChangeDetail =
  | { area: 'updates'; packages: MonitorPlannedPackage[]; refreshedAt: string }
  | {
      area: 'reboot';
      stops: string[];
      environments: { projectId: string; environmentKey: string }[];
      siblings: { serverId: string; name: string }[];
      kernel: string | null;
    }
  | { area: 'restart'; units: string[] }
  | { area: 'monitorWatcher'; action: 'install' | 'apply' | 'remove' };

/**
 * A plan, as {applet.deploy}'s change set gives it: what the approval covers (`hash`, SHA-256 over every operation,
 * the request, the risk class and when it was made), held in core memory until `expiresAt`. `serverReaches` lists the
 * hosts the Server itself will contact (its mirrors; the webhook's host and the mail relay for the watcher).
 */
export interface MonitorChangePlan {
  planId: string;
  serverId: string;
  hash: string;
  operations: ServerOperation[];
  warnings: ServerChangeWarning[];
  rung: DeployRungInfo;
  context: ApprovalContext;
  serverReaches: string[];
  detail: MonitorChangeDetail;
  createdAt: string;
  expiresAt: string;
}

// ── A reboot, waited for and checked (MON-33) ───────────────────────────────────────────────────────────────────

/**
 * Where a reboot is: `scheduled` (shutdown in a minute: it can still be cancelled), `goingDown` (waiting up to 3
 * minutes for SSH to drop), `returning` (waiting up to 10 minutes for it to come back, polling every 10 s),
 * `verifying` (the kernel and the watched services), then `done`, `notBack` (it didn't come back: an alert),
 * `checkFailed` (it came back with another kernel or a watched service down: an alert) or `cancelled`.
 */
export const MONITOR_REBOOT_STATES = [
  'scheduled',
  'goingDown',
  'returning',
  'verifying',
  'done',
  'notBack',
  'checkFailed',
  'cancelled',
] as const;
export type MonitorRebootState = (typeof MONITOR_REBOOT_STATES)[number];

export interface MonitorReboot {
  serverId: string;
  jobId: string | null;
  state: MonitorRebootState;
  /** When the shutdown fires. */
  at: string;
  expectedKernel: string | null;
  /** The kernel it came back with; null until then. */
  kernel: string | null;
  /** Watched services not running after it came back. */
  servicesDown: string[];
  changedAt: string;
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const version = z.union([
  z.string().regex(MONITOR_PINNED_VERSION_PATTERN),
  z.string().regex(MONITOR_RPM_VERSION_PATTERN),
]);
const unit = z.string().regex(RESTART_UNIT_PATTERN);

export const MonitorPlannedPackageSchema = z.object({
  name: z.string().regex(RPM_PACKAGE_PATTERN),
  from: version.nullable(),
  to: version,
  security: z.boolean(),
  arch: z.string().regex(MONITOR_RPM_ARCH_PATTERN).nullable().optional(),
});

export const MonitorChangeDetailSchema = z.discriminatedUnion('area', [
  z.object({
    area: z.literal('updates'),
    packages: z.array(MonitorPlannedPackageSchema).max(MONITOR_PLANNED_PACKAGES_MAX),
    refreshedAt: MonitorTimeSchema,
  }),
  z.object({
    area: z.literal('reboot'),
    stops: z.array(MonitorNameSchema).max(MONITOR_REBOOT_STOPS_MAX),
    environments: z
      .array(z.object({ projectId: MonitorIdSchema, environmentKey: EnvironmentKeySchema }))
      .max(MONITOR_REBOOT_SIBLINGS_MAX),
    siblings: z
      .array(z.object({ serverId: MonitorIdSchema, name: MonitorNameSchema }))
      .max(MONITOR_REBOOT_SIBLINGS_MAX),
    kernel: MonitorNameSchema.nullable(),
  }),
  z.object({ area: z.literal('restart'), units: z.array(unit).max(RESTART_UNITS_MAX) }),
  z.object({ area: z.literal('monitorWatcher'), action: z.enum(['install', 'apply', 'remove']) }),
]);

export const MonitorChangePlanSchema = z.object({
  planId: MonitorIdSchema,
  serverId: MonitorIdSchema,
  hash: Sha256HexSchema,
  operations: z.array(ServerOperationSchema).max(SERVER_OPERATIONS_MAX),
  warnings: z.array(ServerChangeWarningSchema).max(SERVER_CHANGE_WARNINGS.length),
  rung: DeployRungInfoSchema,
  context: ApprovalContextSchema,
  serverReaches: z.array(z.string().max(255)).max(MONITOR_SERVER_REACHES_MAX),
  detail: MonitorChangeDetailSchema,
  createdAt: MonitorTimeSchema,
  expiresAt: MonitorTimeSchema,
});

export const MonitorRebootSchema = z.object({
  serverId: MonitorIdSchema,
  jobId: MonitorIdSchema.nullable(),
  state: z.enum(MONITOR_REBOOT_STATES),
  at: MonitorTimeSchema,
  expectedKernel: MonitorNameSchema.nullable(),
  kernel: MonitorNameSchema.nullable(),
  servicesDown: z.array(MonitorNameSchema).max(MONITOR_REBOOT_STOPS_MAX),
  changedAt: MonitorTimeSchema,
});

/** What an apply starts: one of {applet.deploy}'s jobs. */
export const MonitorApplySchema = z.object({ planId: MonitorIdSchema, hash: Sha256HexSchema });
export const MonitorJobStartedSchema = z.object({ jobId: MonitorIdSchema });
