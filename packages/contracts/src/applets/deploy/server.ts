import { z } from 'zod';

import { ServerFirewallSchema, type ServerFirewall } from '#contracts/server-reads/firewall';
import { PHP_VERSION_PATTERN } from '#contracts/server-reads/probe';

// The probe's and the ufw reader's types are shared with {applet.monitor} (monitor applet design §4.13, 2.59.0): they
// live in server-reads/ and are re-exported here under their names.
export * from '#contracts/server-reads/firewall';
export * from '#contracts/server-reads/probe';

// Deploy Phase 2 plan §3.2–§3.5 and §5.6: what the Server page reads. A read-only probe, and the files {applet.deploy}
// manages with their drift, the sites, workers, cron, firewall and certificates. No field carries a sudo password:
// privileged reads run as root or `sudo -n`, or not at all. Change sets and jobs are in changes.ts.

// ── Managed files and state ───────────────────────────────────────────────────────────────────────────────────────

/**
 * §3.2: `handEdited`, the header's hash isn't the live body's; `outOfDate`, the header matches but the project file
 * renders something else; `missing`, expected and absent; `foreign`, a file at a managed path with no header.
 */
export const MANAGED_DRIFTS = ['none', 'handEdited', 'outOfDate', 'missing', 'foreign'] as const;
export type ManagedDrift = (typeof MANAGED_DRIFTS)[number];

/**
 * The area whose change set rewrites a managed file: a site's nginx file and PHP-FPM pool are both `site`; sshd's
 * drop-ins, the deploy user's keys, the swap unit, apt's files and the profile are `provision`'s.
 */
export const MANAGED_FILE_AREAS = [
  'site',
  'tls',
  'workers',
  'cron',
  'provision',
  'backup',
  'heartbeat',
  'monitorAccess',
] as const;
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

// ── Limits and helpers ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * The folders {applet.deploy} writes managed files into (§3.4; deploy Phase 3 plan §3.2 for the next six, deploy
 * Phase 4 plan §3.4 for the next three, monitor applet design §4.8 for the last three), in an order the core maps to
 * areas, one area per pattern; the core also checks the `<exe>-` name. sshd keeps the first value it reads, and cloud images ship `50-cloud-init.conf`, so
 * provisioning's drop-ins start `00-`.
 */
export const MANAGED_PATH_PATTERNS: readonly RegExp[] = [
  /^\/etc\/nginx\/sites-available\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/php\/\d+\.\d+\/fpm\/pool\.d\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/supervisor\/conf\.d\/[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/cron\.d\/[A-Za-z0-9_-]{1,120}$/, // Debian's cron ignores names with a `.`
  /^\/etc\/letsencrypt\/renewal-hooks\/deploy\/[A-Za-z0-9_-]{1,120}$/,
  /^\/etc\/ssh\/sshd_config\.d\/00-[A-Za-z0-9_-]{1,120}\.conf$/,
  /^\/etc\/ssh\/[A-Za-z0-9_-]{1,60}-keys\/[a-z_][a-z0-9_-]{0,31}$/, // the deploy user's keys, named by the user
  /^\/etc\/systemd\/system\/[A-Za-z0-9_-]{1,120}\.service$/,
  /^\/etc\/apt\/apt\.conf\.d\/[A-Za-z0-9_-]{1,120}$/,
  /^\/etc\/apt\/sources\.list\.d\/[A-Za-z0-9_-]{1,120}\.sources$/,
  /^\/etc\/[A-Za-z0-9_-]{1,60}\/provision\.conf$/,
  // Deploy Phase 4 plan §3.4 (2.36.0): a backup's timer and the script its service runs (`backup`), then a
  // heartbeat's timer (`heartbeat`). Their `.service` units match the systemd pattern above, so PR 7's managedArea
  // decides `<exe>-backup-*` and `<exe>-heartbeat-*` service units by name. A heartbeat's own file, which holds its
  // URL, is never a managed path: no change set can show it.
  /^\/etc\/systemd\/system\/[A-Za-z0-9_-]{1,60}-backup-[a-z0-9][a-z0-9-]{0,31}\.timer$/,
  /^\/usr\/local\/lib\/[A-Za-z0-9_-]{1,60}\/backup-[a-z0-9][a-z0-9-]{0,31}\.sh$/,
  /^\/etc\/systemd\/system\/[A-Za-z0-9_-]{1,60}-heartbeat-[a-z0-9][a-z0-9-]{0,31}\.timer$/,
  // Monitor applet design §4.8 (2.60.0): the monitor login's sudoers file (no `.` in the name: sudo skips those), its
  // read helper, and the list of root-only logs the helper may read (`monitorAccess`). The login's keys file is the
  // keys folder's pattern above.
  /^\/etc\/sudoers\.d\/[A-Za-z0-9_-]{1,60}-monitor$/,
  /^\/usr\/local\/lib\/[A-Za-z0-9_-]{1,60}\/monitor-read$/,
  /^\/etc\/[A-Za-z0-9_-]{1,60}\/monitor-sources\.conf$/,
];

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

const iso = z.string();
const count = z.number().int().nonnegative();
const text = (max: number) => z.string().max(max);

export const ManagedDriftSchema = z.enum(MANAGED_DRIFTS);
export const ManagedFileAreaSchema = z.enum(MANAGED_FILE_AREAS);

export const ManagedPathSchema = z
  .string()
  .max(256)
  .refine((path) => MANAGED_PATH_PATTERNS.some((pattern) => pattern.test(path)), 'Not a managed path');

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
  php: z.string().regex(PHP_VERSION_PATTERN).nullable(),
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
