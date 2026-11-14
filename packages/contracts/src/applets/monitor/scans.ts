import { z } from 'zod';

import { SuiteErrorCodeSchema, type SuiteErrorCode } from '#contracts/errors';
import { MonitorInventoryFileSchema, type MonitorInventoryFile } from './inventory';
import { MonitorIdSchema, MonitorTimeSchema } from './servers';
import { MonitorVulnCountsSchema, type MonitorVulnCounts } from './vulns';

// Monitor applet design §4.6 and MON-23 (WP 16.9, Phase 2): a scan reads the inventory, matches it, and checks
// hardening, certificates and end of life. It runs daily, on demand, and when a server's live release changes; the
// last 30 are kept per target. A scan of a Project reads its lockfiles and its local runtimes only.

/** A server, or the local Project (its lockfiles, through the projects service). */
export type MonitorScanTarget = { serverId: string } | { projectId: string };

export const MonitorScanTargetSchema = z.union([
  z.strictObject({ serverId: MonitorIdSchema }),
  z.strictObject({ projectId: MonitorIdSchema }),
]);

export const MONITOR_SCAN_TRIGGERS = ['manual', 'daily', 'release'] as const;
export const MONITOR_SCAN_STATES = ['running', 'done', 'failed', 'cancelled'] as const;
/** Where a running scan is. */
export const MONITOR_SCAN_STEPS = [
  'inventory',
  'matching',
  'hardening',
  'certificates',
  'endOfLife',
] as const;
export const MONITOR_SCANS_KEPT = 30;
export const MONITOR_SCAN_FILES_MAX = 100;

/**
 * One scan. `packages` and `private` count the inventory; `counts` the open findings after it, ignored ones left
 * out; `newFindings` and `fixedFindings` its diff against the scan before. `error` is a code only (TOOL_FAILED never
 * carries the server's stderr).
 */
export interface MonitorScan {
  scanId: string;
  target: MonitorScanTarget;
  trigger: (typeof MONITOR_SCAN_TRIGGERS)[number];
  state: (typeof MONITOR_SCAN_STATES)[number];
  step: (typeof MONITOR_SCAN_STEPS)[number] | null;
  startedAt: string;
  finishedAt: string | null;
  files: MonitorInventoryFile[];
  packages: number;
  private: number;
  counts: MonitorVulnCounts;
  newFindings: number;
  fixedFindings: number;
  error: SuiteErrorCode | null;
}

const count = z.number().int().nonnegative();

export const MonitorScanSchema = z.object({
  scanId: MonitorIdSchema,
  target: MonitorScanTargetSchema,
  trigger: z.enum(MONITOR_SCAN_TRIGGERS),
  state: z.enum(MONITOR_SCAN_STATES),
  step: z.enum(MONITOR_SCAN_STEPS).nullable(),
  startedAt: MonitorTimeSchema,
  finishedAt: MonitorTimeSchema.nullable(),
  files: z.array(MonitorInventoryFileSchema).max(MONITOR_SCAN_FILES_MAX),
  packages: count,
  private: count,
  counts: MonitorVulnCountsSchema,
  newFindings: count,
  fixedFindings: count,
  error: SuiteErrorCodeSchema.nullable(),
});
