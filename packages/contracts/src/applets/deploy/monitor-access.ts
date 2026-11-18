import { z } from 'zod';

import { ProvisionLoginKeysSchema } from './provision-profile';

// Monitor applet design §4.2 and §4.8, MON-29 (WP 16.14, 2.60.0): the `monitorAccess` change-set area. `install`
// makes the key-only `<exe>-monitor` login (no password, in `adm` and `systemd-journal`, never `docker`, never more
// for the app's user), its keys in root's keys folder, one sudoers line for the root-owned read helper, the helper,
// and the list of root-only logs the helper may read; `apply` rewrites that list alone (the monitor applet's
// update, so what root may read is itself a reviewed change set); `remove` takes all of it away again. Each is
// planned first and gated as provisioning is (risk class `provision`). The provisioning module of the same name
// plans `install` when the profile turns it on. No field holds a secret: the keys are public halves.

/** At most this many root-only logs the read helper may read. */
export const MONITOR_ACCESS_SOURCES_MAX = 64;

/** A source's id as the monitor applet names its logs (`/var/log/nginx/shop.access.log`, `nginx:shop.access`). */
export const MONITOR_ACCESS_SOURCE_ID = /^[A-Za-z0-9:._/@+-]{1,256}$/;
/** A plain path under /var/log: the only logs the helper reads as root, through the shared safe-read check. */
export const MONITOR_ACCESS_SOURCE_PATH = /^\/var\/log\/[A-Za-z0-9._/@+-]{1,1000}$/;

/** A root-only log the read helper may read, by the monitor applet's source id. */
export interface MonitorAccessSource {
  id: string;
  path: string;
}

export const MonitorAccessSourceSchema = z.strictObject({
  id: z.string().regex(MONITOR_ACCESS_SOURCE_ID),
  path: z
    .string()
    .regex(MONITOR_ACCESS_SOURCE_PATH)
    .refine((path) => !path.split('/').some((part) => part === '.' || part === '..'), 'A plain path'),
});

const unique = (values: readonly string[]) => new Set(values).size === values.length;

const SourcesSchema = z
  .array(MonitorAccessSourceSchema)
  .max(MONITOR_ACCESS_SOURCES_MAX)
  .refine((sources) => unique(sources.map((source) => source.id)), 'Each source id once')
  .refine((sources) => unique(sources.map((source) => source.path)), 'Each path once');

export type MonitorAccessChangeRequest =
  | { area: 'monitorAccess'; action: 'install'; keys: string[]; sources: MonitorAccessSource[] }
  | { area: 'monitorAccess'; action: 'apply'; sources: MonitorAccessSource[] }
  | { area: 'monitorAccess'; action: 'remove' };

const area = { area: z.literal('monitorAccess') };

export const MonitorAccessChangeRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({
    ...area,
    action: z.literal('install'),
    keys: ProvisionLoginKeysSchema,
    sources: SourcesSchema,
  }),
  z.strictObject({ ...area, action: z.literal('apply'), sources: SourcesSchema }),
  z.strictObject({ ...area, action: z.literal('remove') }),
]);
