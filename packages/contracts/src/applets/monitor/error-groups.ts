import { z } from 'zod';

import { utf8Text } from '#contracts/text';
import {
  MONITOR_LOG_DETAIL_BYTES,
  MONITOR_LOG_MESSAGE_BYTES,
  MonitorLogKindSchema,
  type MonitorLogKind,
} from './logs';
import { MonitorIdSchema, MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.5 and MON-12 (WP 16.1): error lines grouped by fingerprint, kept on this computer 90 days
// after they were last seen. A resolved group that recurs is marked regressed. The title, culprit and sample are the
// server's text after redaction.

export const MONITOR_ERROR_STATUSES = ['open', 'resolved', 'ignored'] as const;
export type MonitorErrorStatus = (typeof MONITOR_ERROR_STATUSES)[number];
export const MonitorErrorStatusSchema = z.enum(MONITOR_ERROR_STATUSES);

export const MONITOR_ERROR_SORTS = ['lastSeen', 'count', 'firstSeen'] as const;
export type MonitorErrorSort = (typeof MONITOR_ERROR_SORTS)[number];

/** Hourly counts: the last 24 hours, oldest first. */
export const MONITOR_ERROR_HOURS = 24;
export const MONITOR_ERROR_PAGE_MAX = 100;
/** Groups one `monitor.errors.changed` event carries. */
export const MONITOR_ERROR_EVENT_MAX = 50;
export const MONITOR_ERROR_TITLE_MAX = 300;

/** A group for lists, without its sample. */
export interface MonitorErrorGroupSummary {
  groupId: string;
  serverId: string;
  kind: MonitorLogKind;
  level: number;
  title: string;
  culprit: string | null;
  count: number;
  hourly: number[];
  firstSeen: string;
  lastSeen: string;
  status: MonitorErrorStatus;
  regressedAt: string | null;
}

export interface MonitorErrorGroup extends MonitorErrorGroupSummary {
  firstRelease: string | null;
  lastRelease: string | null;
  sample: { at: string; sourceId: string; message: string; detail: string | null };
}

const count = z.number().int().nonnegative();

export const MonitorErrorGroupSummarySchema = z.object({
  groupId: MonitorIdSchema,
  serverId: MonitorIdSchema,
  kind: MonitorLogKindSchema,
  level: z.number().int().min(0).max(5),
  title: z.string().max(MONITOR_ERROR_TITLE_MAX),
  culprit: z.string().max(1024).nullable(),
  count,
  hourly: z.array(count).max(MONITOR_ERROR_HOURS),
  firstSeen: MonitorTimeSchema,
  lastSeen: MonitorTimeSchema,
  status: MonitorErrorStatusSchema,
  regressedAt: MonitorTimeSchema.nullable(),
});

export const MonitorErrorGroupSchema = MonitorErrorGroupSummarySchema.extend({
  firstRelease: MonitorNameSchema.nullable(),
  lastRelease: MonitorNameSchema.nullable(),
  sample: z.object({
    at: MonitorTimeSchema,
    sourceId: MonitorIdSchema,
    message: utf8Text(MONITOR_LOG_MESSAGE_BYTES, 'A log message'),
    detail: utf8Text(MONITOR_LOG_DETAIL_BYTES, 'A log detail').nullable(),
  }),
});
