import { z } from 'zod';

import { MONITOR_ACCESS_SOURCE_ID } from '#contracts/applets/deploy/monitor-access';
import { MonitorRulesSchema, type MonitorRules } from '#contracts/applets/monitor/alerts';
import { MonitorLogKindSchema, type MonitorLogKind } from '#contracts/applets/monitor/logs';
import { MONITOR_UNIT_PATTERN } from '#contracts/applets/monitor/services';
import {
  MonitorSiteNameSchema,
  MonitorSitePathSchema,
  MonitorSiteStatusSchema,
} from '#contracts/applets/monitor/sites';

// Monitor applet design §4.10, MON-35–MON-37 (2.61.0; WP 16.20 builds it): the `monitorWatcher` change-set area, which
// keeps checking a Server while {brand} is closed. `install` writes the script, its config, and the service and timer
// that run it every 5 minutes as the monitor login (never root); `apply` rewrites the config alone; `remove` takes it
// all away. Each is planned, shown exactly, approved (risk class `provision`) and drift-checked like every managed
// file, and needs the monitor login (`monitorAccess`).
//
// The config is the app's own rules and thresholds, the units it watches and the log sources whose error lines it
// counts, so the watcher and the app judge alike and never alert twice for one thing. It says which channels are on
// and the webhook's format, never where they go: the webhook URL and the e-mail address are channel secrets
// (secrets.ts), written over stdin into a root-only file the service reads as a credential. The watcher never applies,
// restarts or reboots anything.

/** The webhook's body: `{ server, rule, severity, title, at }` as JSON, or Slack's, Discord's or ntfy's own shape. */
export const MONITOR_WEBHOOK_FORMATS = ['json', 'slack', 'discord', 'ntfy'] as const;
export type MonitorWebhookFormat = (typeof MONITOR_WEBHOOK_FORMATS)[number];
export const MonitorWebhookFormatSchema = z.enum(MONITOR_WEBHOOK_FORMATS);

export const MONITOR_WATCHER_UNITS_MAX = 100;
export const MONITOR_WATCHER_SOURCES_MAX = 32;
export const MONITOR_WATCHER_SITES_MAX = 40;

/** A log file whose error lines the watcher counts from its last offset: a plain absolute path the login can read. */
export interface MonitorWatcherSource {
  id: string;
  path: string;
  kind: MonitorLogKind;
}

/**
 * A site check the watcher runs from the server, as the app's (2.64.0, monitor.sites.list): the site nginx serves, the
 * path, whether its block has TLS, the port, and the status it expects instead of any 2xx or 3xx.
 */
export interface MonitorWatcherSite {
  name: string;
  path: string;
  tls: boolean;
  port: number;
  expect: number | null;
}

export interface MonitorWatcherConfig {
  rules: MonitorRules;
  units: string[];
  sources: MonitorWatcherSource[];
  /** Server observability (2.64.0): the site checks, so a site that is down alerts while the app is closed. */
  sites?: MonitorWatcherSite[];
  /** Which channels are on: the webhook's format, or null when it is off. */
  channels: { webhook: MonitorWebhookFormat | null; email: boolean };
  /** At most this many messages an hour (the app's `monitor.notifications.perServerPerHour`). */
  perHour: number;
}

export type MonitorWatcherChangeRequest =
  | { area: 'monitorWatcher'; action: 'install' | 'apply'; config: MonitorWatcherConfig }
  | { area: 'monitorWatcher'; action: 'remove' };

const unique = (values: readonly string[]) => new Set(values).size === values.length;

const SOURCE_PATH = /^\/[A-Za-z0-9._/@+-]{1,1023}$/;

export const MonitorWatcherSourceSchema = z.strictObject({
  id: z.string().regex(MONITOR_ACCESS_SOURCE_ID),
  path: z
    .string()
    .regex(SOURCE_PATH)
    .refine((path) => !path.split('/').some((part) => part === '.' || part === '..'), 'A plain path'),
  kind: MonitorLogKindSchema,
});

export const MonitorWatcherConfigSchema = z.strictObject({
  rules: MonitorRulesSchema,
  units: z
    .array(z.string().regex(MONITOR_UNIT_PATTERN))
    .max(MONITOR_WATCHER_UNITS_MAX)
    .refine(unique, 'Each unit once'),
  sources: z
    .array(MonitorWatcherSourceSchema)
    .max(MONITOR_WATCHER_SOURCES_MAX)
    .refine((sources) => unique(sources.map((source) => source.id)), 'Each source once'),
  sites: z
    .array(
      z.strictObject({
        name: MonitorSiteNameSchema,
        path: MonitorSitePathSchema,
        tls: z.boolean(),
        port: z.number().int().min(1).max(65_535),
        expect: MonitorSiteStatusSchema.nullable(),
      }),
    )
    .max(MONITOR_WATCHER_SITES_MAX)
    .refine((sites) => unique(sites.map((site) => `${site.name}${site.path}`)), 'Each site’s path once')
    .optional(),
  channels: z.strictObject({ webhook: MonitorWebhookFormatSchema.nullable(), email: z.boolean() }),
  perHour: z.number().int().min(1).max(60),
});

const area = { area: z.literal('monitorWatcher') };

export const MonitorWatcherChangeRequestSchema = z.discriminatedUnion('action', [
  z.strictObject({ ...area, action: z.enum(['install', 'apply']), config: MonitorWatcherConfigSchema }),
  z.strictObject({ ...area, action: z.literal('remove') }),
]);
