import { z } from 'zod';

import { MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.4 "Updates and the kernel" and MON-13 to MON-15 (WP 16.1): what the server's own tools say
// is pending (apt with unattended-upgrades and needrestart, dnf updateinfo on the RHEL family). Phase 1 changes
// nothing: `copyCommand` is the exact line for the user to run themselves (D19).

export const MONITOR_PACKAGE_FAMILIES = ['apt', 'dnf', 'unknown'] as const;
export type MonitorPackageFamily = (typeof MONITOR_PACKAGE_FAMILIES)[number];

export const MONITOR_PENDING_MAX = 2000;
export const MONITOR_HELD_MAX = 500;
export const MONITOR_REBOOT_PACKAGES_MAX = 100;
export const MONITOR_RESTART_SERVICES_MAX = 200;
export const MONITOR_COPY_COMMAND_MAX = 16 * 1024;

export interface MonitorPendingUpdate {
  name: string;
  from: string;
  to: string;
  security: boolean;
  origin: string;
  phased: boolean;
  firstSeenAt: string; // when this computer first saw it pending, for "waited N days"
}

export interface MonitorKernel {
  running: string;
  newestInstalled: string | null;
  pending: string | null;
  rebootRequired: boolean;
  rebootPackages: string[];
  livepatch: 'active' | 'inactive' | null;
}

export interface MonitorUpdates {
  family: MonitorPackageFamily;
  checkedAt: string;
  listsUpdatedAt: string | null;
  pending: MonitorPendingUpdate[];
  held: string[];
  removals: number;
  kernel: MonitorKernel;
  needsRestart: { checked: boolean; services: string[] };
  unattended: {
    installed: boolean;
    enabled: boolean;
    lastRunAt: string | null;
    lastOutcome: 'ok' | 'failed' | null;
  };
  copyCommand: string | null;
}

export const MonitorPendingUpdateSchema = z.object({
  name: MonitorNameSchema,
  from: MonitorNameSchema,
  to: MonitorNameSchema,
  security: z.boolean(),
  origin: MonitorNameSchema,
  phased: z.boolean(),
  firstSeenAt: MonitorTimeSchema,
});

export const MonitorUpdatesSchema = z.object({
  family: z.enum(MONITOR_PACKAGE_FAMILIES),
  checkedAt: MonitorTimeSchema,
  listsUpdatedAt: MonitorTimeSchema.nullable(),
  pending: z.array(MonitorPendingUpdateSchema).max(MONITOR_PENDING_MAX),
  held: z.array(MonitorNameSchema).max(MONITOR_HELD_MAX),
  removals: z.number().int().nonnegative(),
  kernel: z.object({
    running: MonitorNameSchema,
    newestInstalled: MonitorNameSchema.nullable(),
    pending: MonitorNameSchema.nullable(),
    rebootRequired: z.boolean(),
    rebootPackages: z.array(MonitorNameSchema).max(MONITOR_REBOOT_PACKAGES_MAX),
    livepatch: z.enum(['active', 'inactive']).nullable(),
  }),
  needsRestart: z.object({
    checked: z.boolean(),
    services: z.array(MonitorNameSchema).max(MONITOR_RESTART_SERVICES_MAX),
  }),
  unattended: z.object({
    installed: z.boolean(),
    enabled: z.boolean(),
    lastRunAt: MonitorTimeSchema.nullable(),
    lastOutcome: z.enum(['ok', 'failed']).nullable(),
  }),
  copyCommand: z.string().max(MONITOR_COPY_COMMAND_MAX).nullable(),
});
