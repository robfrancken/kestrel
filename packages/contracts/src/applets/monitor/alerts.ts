import { z } from 'zod';

import { MonitorIdSchema, MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.11 and MON-16 (WP 16.1): rules, the alerts they open and the notifications they send. An
// alert is keyed by (server, rule, subject): the unit, the mount, the address, or empty for a server-wide rule. Its
// title and body are built from facts only (names, versions, counts): never a log line or a secret.

/** Phase 1's rules; Phase 2 adds `vulnerability`, `certificate`, `endOfLife` and `hardening` (16.9). */
export const MONITOR_RULE_IDS = [
  'securityUpdates',
  'kernel',
  'serviceDown',
  'unreachable',
  'hostKeyChanged',
  'errorSpike',
  'newErrorGroup',
  'disk',
  'memory',
  'newLoginAddress',
] as const;
export type MonitorRuleId = (typeof MONITOR_RULE_IDS)[number];
export const MonitorRuleIdSchema = z.enum(MONITOR_RULE_IDS);

/** Every rule but `hostKeyChanged`, which is always on: no setting or server switch turns it off. */
export const MONITOR_SWITCHABLE_RULES = [
  'securityUpdates',
  'kernel',
  'serviceDown',
  'unreachable',
  'errorSpike',
  'newErrorGroup',
  'disk',
  'memory',
  'newLoginAddress',
] as const satisfies readonly Exclude<MonitorRuleId, 'hostKeyChanged'>[];

export const MONITOR_SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'] as const;
export type MonitorSeverity = (typeof MONITOR_SEVERITIES)[number];

export const MONITOR_ALERT_STATES = ['firing', 'resolved', 'snoozed'] as const;
export type MonitorAlertState = (typeof MONITOR_ALERT_STATES)[number];
export const MonitorAlertStateSchema = z.enum(MONITOR_ALERT_STATES);

/**
 * The rules' defaults and thresholds (setting `monitor.rules`, §4.11); each server can switch a rule off
 * (`monitor.rules.setForServer`). Fixed parts of a rule (two checks for `serviceDown`, three cycles for
 * `unreachable`) aren't settings.
 */
export interface MonitorRules {
  securityUpdates: { enabled: boolean; days: number; reminderDays: number };
  kernel: { enabled: boolean; reminderDays: number };
  serviceDown: { enabled: boolean };
  unreachable: { enabled: boolean };
  errorSpike: { enabled: boolean; minCount: number; factor: number };
  newErrorGroup: { enabled: boolean; allSources: boolean }; // off: app and PHP-FPM sources only
  disk: { enabled: boolean; pct: number };
  memory: { enabled: boolean; availablePct: number; samples: number };
  newLoginAddress: { enabled: boolean; days: number };
}

const days = z.number().int().min(1).max(365);
const enabled = z.boolean();

// Each rule has its own default, so a saved value from before a rule was added still parses.
export const MonitorRulesSchema = z.strictObject({
  securityUpdates: z
    .strictObject({ enabled, days, reminderDays: days })
    .default(() => ({ enabled: true, days: 3, reminderDays: 7 })),
  kernel: z.strictObject({ enabled, reminderDays: days }).default(() => ({ enabled: true, reminderDays: 7 })),
  serviceDown: z.strictObject({ enabled }).default(() => ({ enabled: true })),
  unreachable: z.strictObject({ enabled }).default(() => ({ enabled: true })),
  errorSpike: z
    .strictObject({
      enabled,
      minCount: z.number().int().min(1).max(100_000),
      factor: z.number().min(1).max(20),
    })
    .default(() => ({ enabled: true, minCount: 20, factor: 3 })),
  newErrorGroup: z
    .strictObject({ enabled, allSources: z.boolean() })
    .default(() => ({ enabled: true, allSources: false })),
  disk: z
    .strictObject({ enabled, pct: z.number().int().min(50).max(99) })
    .default(() => ({ enabled: true, pct: 90 })),
  memory: z
    .strictObject({
      enabled,
      availablePct: z.number().int().min(1).max(50),
      samples: z.number().int().min(1).max(20),
    })
    .default(() => ({ enabled: true, availablePct: 10, samples: 3 })),
  newLoginAddress: z.strictObject({ enabled, days }).default(() => ({ enabled: true, days: 30 })),
});

/** Every rule at its default. Returns a fresh object each call. */
export function defaultMonitorRules(): MonitorRules {
  return MonitorRulesSchema.parse({});
}

export const MONITOR_ALERT_TITLE_MAX = 200;
export const MONITOR_ALERT_BODY_MAX = 1000;
export const MONITOR_ALERTS_PAGE_MAX = 200;

export interface MonitorAlert {
  alertId: string;
  serverId: string;
  ruleId: MonitorRuleId;
  subject: string | null;
  severity: MonitorSeverity;
  state: MonitorAlertState;
  title: string;
  body: string;
  openedAt: string;
  changedAt: string;
  resolvedAt: string | null;
  snoozedUntil: string | null;
  muted: boolean; // its server is muted: kept and shown, never notified
  sentByWatcher: { at: string; via: 'webhook' | 'email' } | null; // Phase 3's watcher; null until then
}

export const MonitorAlertSchema = z.object({
  alertId: MonitorIdSchema,
  serverId: MonitorIdSchema,
  ruleId: MonitorRuleIdSchema,
  subject: MonitorNameSchema.nullable(),
  severity: z.enum(MONITOR_SEVERITIES),
  state: MonitorAlertStateSchema,
  title: z.string().min(1).max(MONITOR_ALERT_TITLE_MAX),
  body: z.string().max(MONITOR_ALERT_BODY_MAX),
  openedAt: MonitorTimeSchema,
  changedAt: MonitorTimeSchema,
  resolvedAt: MonitorTimeSchema.nullable(),
  snoozedUntil: MonitorTimeSchema.nullable(),
  muted: z.boolean(),
  sentByWatcher: z.object({ at: MonitorTimeSchema, via: z.enum(['webhook', 'email']) }).nullable(),
});
