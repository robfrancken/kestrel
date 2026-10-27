import { z } from 'zod';

// Deploy Phase 2 plan §3.2–§3.5 and §5.6: what the Server page reads. A read-only probe, and the files {applet.deploy}
// manages with their drift, the sites, workers, cron, firewall and certificates. No field carries a sudo password:
// privileged reads run as root or `sudo -n`, or not at all. Change sets and jobs are in changes.ts.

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

// ── Limits and helpers ───────────────────────────────────────────────────────────────────────────────────────────

export const FIREWALL_RULES_MAX = 100;
/** The longest `from` ufw takes: an IPv6 address with an embedded IPv4 one and a prefix is 49 characters. */
export const FIREWALL_FROM_MAX_LENGTH = 64;

/**
 * The folders {applet.deploy} writes managed files into (§3.4; deploy Phase 3 plan §3.2 for the next six, deploy
 * Phase 4 plan §3.4 for the last three), in an order the core maps to areas, one area per pattern; the core also
 * checks the `<exe>-` name. sshd keeps the first value it reads, and cloud images ship `50-cloud-init.conf`, so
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
const PHP_VERSION = /^\d{1,2}\.\d{1,2}$/;
const ABSOLUTE_PATH = /^(?:\/[A-Za-z0-9._-]+)+$/;

const absolutePath = z
  .string()
  .max(1024)
  .regex(ABSOLUTE_PATH)
  .refine((path) => !path.split('/').some((part) => part === '.' || part === '..'), 'No . or .. segment');

export const ServerPrivilegeSchema = z.enum(SERVER_PRIVILEGES);
export const ServerServiceIdSchema = z.enum(SERVER_SERVICE_IDS);
export const ManagedDriftSchema = z.enum(MANAGED_DRIFTS);
export const ManagedFileAreaSchema = z.enum(MANAGED_FILE_AREAS);

export const ManagedPathSchema = z
  .string()
  .max(256)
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
      .max(FIREWALL_FROM_MAX_LENGTH)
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
