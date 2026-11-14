import { z } from 'zod';

import { MonitorIdSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.7 and MON-25 (WP 16.9, Phase 2): end of life, from endoflife.date's product data. A
// distro-built package follows the OS release's support; one from a PPA or upstream follows upstream's. Past its end
// of life is high; ending within 90 days is info.

/** The products, by endoflife.date's own slug. */
export const MONITOR_EOL_PRODUCTS = [
  'ubuntu',
  'debian',
  'almalinux',
  'rocky-linux',
  'php',
  'nodejs',
  'nginx',
  'mysql',
  'mariadb',
  'postgresql',
  'redis',
  'laravel',
] as const;
export type MonitorEolProduct = (typeof MONITOR_EOL_PRODUCTS)[number];

/**
 * Where the installed version came from (`apt-cache policy`): the distro's archive (`distroUniverse` for Ubuntu's
 * universe component: no guaranteed security updates without Ubuntu Pro), a PPA, NodeSource, nginx.org, another
 * upstream source, or unknown.
 */
export const MONITOR_EOL_ORIGINS = [
  'distro',
  'distroUniverse',
  'ppa',
  'nodesource',
  'nginxOrg',
  'upstream',
  'unknown',
] as const;
export type MonitorEolOrigin = (typeof MONITOR_EOL_ORIGINS)[number];

/** `securityOnly`: active support ended, security fixes go on; `endingSoon`: ends within 90 days. */
export const MONITOR_EOL_STATUSES = ['supported', 'securityOnly', 'endingSoon', 'ended', 'unknown'] as const;
export type MonitorEolStatus = (typeof MONITOR_EOL_STATUSES)[number];

/**
 * One product as installed. `follows`: whose support applies, the OS release's or upstream's. `latest`: upstream's
 * latest patch of this release, for an upstream build behind it (distro versions differ by design). `where`: the
 * server, or the local Project's runtime.
 */
export interface MonitorEolItem {
  product: MonitorEolProduct;
  version: string;
  release: string | null;
  origin: MonitorEolOrigin;
  follows: 'os' | 'upstream';
  status: MonitorEolStatus;
  eolFrom: string | null;
  eoasFrom: string | null;
  latest: string | null;
  severity: 'high' | 'info' | null;
  where: { kind: 'server' } | { kind: 'project'; projectId: string };
}

const version = z.string().min(1).max(64);

export const MonitorEolItemSchema = z.object({
  product: z.enum(MONITOR_EOL_PRODUCTS),
  version,
  release: version.nullable(),
  origin: z.enum(MONITOR_EOL_ORIGINS),
  follows: z.enum(['os', 'upstream']),
  status: z.enum(MONITOR_EOL_STATUSES),
  eolFrom: MonitorTimeSchema.nullable(),
  eoasFrom: MonitorTimeSchema.nullable(),
  latest: version.nullable(),
  severity: z.enum(['high', 'info']).nullable(),
  where: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('server') }),
    z.object({ kind: z.literal('project'), projectId: MonitorIdSchema }),
  ]),
});

export const MONITOR_EOL_ITEMS_MAX = 50;

/** `dataAt`: when endoflife.date's data was last fetched; null when it never was (the data setting is off). */
export interface MonitorEolList {
  items: MonitorEolItem[];
  dataAt: string | null;
}

export const MonitorEolListSchema = z.object({
  items: z.array(MonitorEolItemSchema).max(MONITOR_EOL_ITEMS_MAX),
  dataAt: MonitorTimeSchema.nullable(),
});
