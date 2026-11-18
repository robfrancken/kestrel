import {
  MONITOR_SCAN_STEPS,
  MONITOR_SCANS_KEPT,
  MONITOR_VULN_SEVERITIES,
  type MonitorScan,
  type MonitorScanTarget,
  type MonitorVulnCounts,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { serverChanged } from './activity';
import { iso } from './series';
import {
  countsOf,
  findingsOf,
  inventoryFilesOf,
  inventoryOf,
  privateCountOf,
  scanTargetOf,
  type Target,
} from './security';
import { later, monitorStore, nextId } from './store';

// Scans in the monitor mock (monitor applet design §4.6, MON-23; WP 16.9 for WP 16.15): one runs through its steps,
// each a monitor.scan.changed, and ends with what it found against the scan before. One scan per target at a time; the
// last 30 are kept per target. The world scenario has three daily scans of each server.

export const SCAN_STEP_MS = 150;
const DAY = 86_400_000;

const sameTarget = (a: MonitorScanTarget, b: MonitorScanTarget): boolean =>
  'serverId' in a
    ? 'serverId' in b && a.serverId === b.serverId
    : 'projectId' in b && a.projectId === b.projectId;

/** A target's scans, newest first. */
export const scansOf = (mock: MockState, target: MonitorScanTarget): MonitorScan[] =>
  monitorStore(mock).scans.filter((scan) => sameTarget(scan.target, target));

const total = (counts: MonitorVulnCounts): number =>
  MONITOR_VULN_SEVERITIES.reduce((sum, severity) => sum + counts[severity], 0);

/** What the scan found: the inventory, the open findings, and the diff against the target's last finished scan. */
function finish(mock: MockState, scan: MonitorScan, target: Target, at: number): void {
  const before = scansOf(mock, scan.target).find((other) => other !== scan && other.state === 'done');
  scan.state = 'done';
  scan.step = null;
  scan.finishedAt = iso(at);
  scan.files = inventoryFilesOf(target);
  scan.packages = inventoryOf(mock, target).length;
  scan.private = privateCountOf(target);
  scan.counts = countsOf(findingsOf(mock, target));
  const diff = before ? total(scan.counts) - total(before.counts) : total(scan.counts);
  scan.newFindings = Math.max(0, diff);
  scan.fixedFindings = Math.max(0, -diff);
}

function record(mock: MockState, target: Target, trigger: MonitorScan['trigger'], at: number): MonitorScan {
  const store = monitorStore(mock);
  const scan: MonitorScan = {
    scanId: nextId(store, 'scan'),
    target: scanTargetOf(target),
    trigger,
    state: 'running',
    step: MONITOR_SCAN_STEPS[0],
    startedAt: iso(at),
    finishedAt: null,
    files: [],
    packages: 0,
    private: 0,
    counts: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 },
    newFindings: 0,
    fixedFindings: 0,
    error: null,
  };
  store.scans.unshift(scan);
  const old = scansOf(mock, scan.target).slice(MONITOR_SCANS_KEPT);
  store.scans = store.scans.filter((kept) => !old.includes(kept));
  return scan;
}

const scanChanged = (mock: MockState, scan: MonitorScan): void =>
  mock.events.broadcast('monitor.scan.changed', { scan: structuredClone(scan) });

/** Starts a scan, or joins the one running for the target; its id. */
export function startScan(mock: MockState, target: Target, trigger: MonitorScan['trigger']): string {
  const running = scansOf(mock, scanTargetOf(target)).find((scan) => scan.state === 'running');
  if (running) return running.scanId;
  const store = monitorStore(mock);
  const scan = record(mock, target, trigger, mock.now().getTime());
  // A server that needs the user fails the scan at once: a scan never prompts (§4.3).
  const blocked =
    target.kind === 'server' && target.watched.status !== null && target.watched.status !== 'checking';
  if (blocked) {
    const error = target.watched.lastError ?? 'SSH_CONNECT_FAILED';
    Object.assign(scan, { state: 'failed', step: null, finishedAt: scan.startedAt, error });
  }
  scanChanged(mock, scan);
  if (blocked) return scan.scanId;
  const step = (next: number): void =>
    later(store, SCAN_STEP_MS, () => {
      // Unwatching the server ends its scan.
      if (target.kind === 'server' && store.watched.get(target.watched.serverId) !== target.watched) {
        Object.assign(scan, { state: 'cancelled', step: null, finishedAt: iso(mock.now().getTime()) });
        return scanChanged(mock, scan);
      }
      if (next < MONITOR_SCAN_STEPS.length) {
        scan.step = MONITOR_SCAN_STEPS[next]!;
        scanChanged(mock, scan);
        return step(next + 1);
      }
      finish(mock, scan, target, mock.now().getTime());
      scanChanged(mock, scan);
      // The overview counts critical and high findings while vulnerability data is on.
      if (target.kind === 'server' && mock.settings['monitor.vulnerabilityData'])
        serverChanged(mock, target.watched.serverId);
    });
  step(1);
  return scan.scanId;
}

/** The world's history: a daily scan of the server on each of the last three days, oldest first. */
export function seedScans(mock: MockState, target: Target, now: number): void {
  for (const daysAgo of [3, 2, 1]) {
    const at = now - daysAgo * DAY;
    finish(mock, record(mock, target, 'daily', at), target, at + 40_000);
  }
}
