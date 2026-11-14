import { z } from 'zod';

import { MonitorIdSchema, MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.4 "Services" and MON-6 (WP 16.1): systemd units and timers (known, failed and pinned),
// Supervisor programs and Docker containers where the login can read them. A watched service is down after two
// failed checks in a row.

export const MONITOR_SERVICE_KINDS = ['systemd', 'timer', 'supervisor', 'docker'] as const;
export type MonitorServiceKind = (typeof MONITOR_SERVICE_KINDS)[number];

export const MONITOR_SERVICE_STATES = ['running', 'stopped', 'failed', 'restarting', 'unknown'] as const;
export type MonitorServiceState = (typeof MONITOR_SERVICE_STATES)[number];

export const MONITOR_SERVICES_MAX = 500;
export const MONITOR_SERVICE_SOURCES_MAX = 16;

/**
 * A systemd unit's name, as `monitor.services.pin` takes it: letters, digits and `:-_.\@`, not starting with `-` (so
 * it can't read as an option), and a known suffix.
 */
export const MONITOR_UNIT_PATTERN =
  /^[A-Za-z0-9:_.\\@][A-Za-z0-9:_.\\@-]{0,239}\.(?:service|timer|socket|target|mount|path)$/;
export const MonitorUnitSchema = z.string().regex(MONITOR_UNIT_PATTERN);

export interface MonitorService {
  id: string;
  kind: MonitorServiceKind;
  name: string;
  state: MonitorServiceState;
  since: string | null;
  restarts: number | null;
  memoryBytes: number | null;
  lastResult: 'success' | 'failed' | null; // timers
  pinned: boolean;
  watched: boolean;
  logSourceIds: string[];
}

export const MonitorServiceSchema = z.object({
  id: MonitorIdSchema,
  kind: z.enum(MONITOR_SERVICE_KINDS),
  name: MonitorNameSchema,
  state: z.enum(MONITOR_SERVICE_STATES),
  since: MonitorTimeSchema.nullable(),
  restarts: z.number().int().nonnegative().nullable(),
  memoryBytes: z.number().int().nonnegative().nullable(),
  lastResult: z.enum(['success', 'failed']).nullable(),
  pinned: z.boolean(),
  watched: z.boolean(),
  logSourceIds: z.array(MonitorIdSchema).max(MONITOR_SERVICE_SOURCES_MAX),
});
