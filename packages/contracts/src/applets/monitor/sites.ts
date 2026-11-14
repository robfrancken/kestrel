import { z } from 'zod';

import { MonitorIdSchema, MonitorTimeSchema } from './servers';

// Server observability (2.64.0; WP 16.22): site checks from the server. For each nginx `server_name` on a watched
// server, a cycle asks the site on the server itself (curl with `--resolve <name>:<port>:127.0.0.1`), https when its
// block has TLS, and records the status and the time as the health metrics `site.status` and `site.ms`, the site's
// name as their series. The path is `/` unless a Project's project file sets paths and expected statuses
// (`monitor.checks`). Nothing is sent anywhere; the request never leaves the server.

/** Sites one server lists at most; checks one project file sets at most. */
export const MONITOR_SITES_MAX = 100;
export const MONITOR_SITE_CHECKS_MAX = 20;

/** A site's name as the nginx scan takes a `server_name`: letters, digits, dots and dashes, no leading dash. */
export const MONITOR_SITE_NAME_PATTERN = /^(?!-)[A-Za-z0-9.-]{1,253}$/;
/** A plain path of safe characters, with no query and no `.` or `..` segment. */
export const MONITOR_SITE_PATH_PATTERN = /^\/[A-Za-z0-9._~/-]{0,255}$/;

export const MonitorSiteNameSchema = z.string().regex(MONITOR_SITE_NAME_PATTERN);
export const MonitorSitePathSchema = z
  .string()
  .regex(MONITOR_SITE_PATH_PATTERN)
  .refine((path) => !path.split('/').some((part) => part === '.' || part === '..'), 'A plain path');
/** The status a check expects instead of any 2xx or 3xx. */
export const MonitorSiteStatusSchema = z.number().int().min(100).max(599);

/**
 * `up`: the last check answered as expected (any 2xx or 3xx, or the expected status) within the slow threshold;
 * `down`: it didn't, in 2 checks in a row; `slow`: its p95 over `monitor.rules.siteSlow`'s window is over its
 * threshold; `unchecked`: no check has run yet.
 */
export const MONITOR_SITE_STATES = ['up', 'down', 'slow', 'unchecked'] as const;
export type MonitorSiteState = (typeof MONITOR_SITE_STATES)[number];

/**
 * One check of a site on a server, as the Health tab lists it. `status` is the last HTTP status, 0 when nothing
 * answered; `ms` the last response time; `p95Ms` over the slow rule's window. `projectId` is the Project whose project
 * file set the check, null for the default `/`.
 */
export interface MonitorSite {
  name: string;
  path: string;
  tls: boolean;
  port: number;
  expect: number | null;
  status: number | null;
  ms: number | null;
  p95Ms: number | null;
  state: MonitorSiteState;
  checkedAt: string | null;
  projectId: string | null;
}

const ms = z.number().int().min(0).max(600_000);

export const MonitorSiteSchema = z.object({
  name: MonitorSiteNameSchema,
  path: MonitorSitePathSchema,
  tls: z.boolean(),
  port: z.number().int().min(1).max(65_535),
  expect: MonitorSiteStatusSchema.nullable(),
  status: z.number().int().min(0).max(599).nullable(),
  ms: ms.nullable(),
  p95Ms: ms.nullable(),
  state: z.enum(MONITOR_SITE_STATES),
  checkedAt: MonitorTimeSchema.nullable(),
  projectId: MonitorIdSchema.nullable(),
});
