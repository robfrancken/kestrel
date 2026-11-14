import {
  suiteError,
  MONITOR_LOG_SOURCES_MAX,
  MONITOR_SWITCHABLE_RULES,
  MonitorIdSchema,
  MonitorLogKindSchema,
  MonitorLogPathSchema,
  MonitorUnitSchema,
  MonitorWebhookFormatSchema,
} from '@suite/contracts';
import { z } from 'zod';

import type { MonitorServerPrefs } from './types';

// Monitor applet design §4.12: a watched Server's prefs, as monitor_servers.prefs_json holds them. Both stores check a
// value with this schema; one an older app wrote differently reads as the defaults.

/** Units a Server may pin: as many as the cycle reads in detail (§4.4). */
export const MONITOR_PINNED_MAX = 64;
/** File sources a Server may add by path. */
export const MONITOR_ADDED_SOURCES_MAX = 32;

const MonitorServerPrefsSchema = z.strictObject({
  loginServerId: MonitorIdSchema.nullable(),
  pinnedUnits: z.array(MonitorUnitSchema).max(MONITOR_PINNED_MAX),
  disabledSources: z.array(MonitorIdSchema).max(MONITOR_LOG_SOURCES_MAX),
  addedSources: z
    .array(z.strictObject({ id: MonitorIdSchema, path: MonitorLogPathSchema, kind: MonitorLogKindSchema }))
    .max(MONITOR_ADDED_SOURCES_MAX),
  rules: z.partialRecord(z.enum(MONITOR_SWITCHABLE_RULES), z.boolean()),
  webhookFormat: MonitorWebhookFormatSchema.optional(),
});

export function defaultMonitorPrefs(): MonitorServerPrefs {
  return { loginServerId: null, pinnedUnits: [], disabledSources: [], addedSources: [], rules: {} };
}

/** The prefs in `value`, or the defaults when it doesn't fit. */
export function parseMonitorPrefs(value: unknown): MonitorServerPrefs {
  const parsed = MonitorServerPrefsSchema.safeParse(value);
  return parsed.success ? parsed.data : defaultMonitorPrefs();
}

/** Checks prefs before they are stored: INVALID_INPUT when they don't fit (too many, or a unit or path refused). */
export function checkMonitorPrefs(prefs: MonitorServerPrefs): MonitorServerPrefs {
  const parsed = MonitorServerPrefsSchema.safeParse(prefs);
  if (!parsed.success) throw suiteError('INVALID_INPUT', 'These monitor settings don’t fit');
  return parsed.data;
}
