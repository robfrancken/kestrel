import {
  isSuiteError,
  MONITOR_SCAN_FILES_MAX,
  type MonitorInventoryFile,
  type MonitorLocation,
  type MonitorScan,
  type MonitorScanTarget,
  type SuiteErrorCode,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';
import { v7 as uuidv7 } from 'uuid';

import type { EventBus, Logger } from '#core/services';
import { privateTest, type PrivateRules } from './inventory/private';
import { readProjectInventory } from './inventory/project';
import type { InventoryFile } from './inventory/types';
import type { AccessRead, InventoryApp, InventoryRead, MonitorRemote } from './seams';
import {
  monitorScanId,
  openProjectScans,
  sweepMonitorProjectDirs,
  type MonitorStore,
  type NewInventoryItem,
  type ScansStore,
} from './store';
import type { RuntimeStatus } from './views';
import type { VulnsService } from './vulns/service';
import type { VulnsStore } from './vulns/store';

// Monitor applet design §4.6 and MON-21, MON-23 (WP 16.10): a scan, the same for a Server and a local Project. It
// starts at the inventory step: the OS's packages and the live releases' lockfiles (a Server), or the Project's
// lockfiles, each package checked against the private filter and written as the target's inventory. Then matching
// (WP 16.11): the inventory's public packages against OSV, while vulnerability data is on, and the scan's counts and
// diff from it. WPs 16.12 and 16.13 add their steps after it. A scan never prompts; its `error` is a code only. A
// Server's runs as one of its checks, over its session (the service's run); a Project's in the core.

/** A daily scan waits this long after the last one began, so a restart doesn't scan again. */
export const SCAN_EVERY_MS = 24 * 3_600_000;

export function newScan(
  target: MonitorScanTarget,
  trigger: MonitorScan['trigger'],
  now: number,
): MonitorScan {
  return {
    scanId: monitorScanId(target, uuidv7()),
    target,
    trigger,
    state: 'running',
    step: 'inventory',
    startedAt: new Date(now).toISOString(),
    finishedAt: null,
    files: [],
    packages: 0,
    private: 0,
    counts: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 },
    newFindings: 0,
    fixedFindings: 0,
    error: null,
  };
}

/** Where a file was read: the Server's OS, an app's live release, or the Project. */
export type FileWhere =
  { kind: 'os' } | { kind: 'release'; app: string } | { kind: 'project'; projectId: string };

function locationOf(where: FileWhere, file: string | null, dev: boolean): MonitorLocation {
  if (where.kind === 'os' || file === null) return { kind: 'os' };
  return where.kind === 'release'
    ? { kind: 'release', app: where.app, file, dev }
    : { kind: 'project', projectId: where.projectId, file, dev };
}

/** The inventory a scan writes: each file for the scan's record, and a row per package; private ones by the rules. */
export function inventoryOf(
  read: readonly { where: FileWhere; file: InventoryFile }[],
  rules: PrivateRules,
): { files: MonitorInventoryFile[]; items: NewInventoryItem[]; private: number } {
  const isPrivate = privateTest(rules);
  const items: NewInventoryItem[] = [];
  for (const { where, file } of read)
    for (const pkg of file.packages)
      items.push({
        ecosystem: pkg.ecosystem,
        name: pkg.name,
        version: pkg.version,
        scope: where.kind === 'project' ? 'project' : file.scope,
        location: locationOf(where, file.file, pkg.dev),
        private: isPrivate(pkg),
      });
  return {
    files: read.slice(0, MONITOR_SCAN_FILES_MAX).map(({ where, file }) => ({
      scope: where.kind === 'project' ? 'project' : file.scope,
      format: file.format,
      location: locationOf(where, file.file, false),
      state: file.state,
      packages: file.packages.length,
    })),
    items,
    private: items.filter((item) => item.private).length,
  };
}

/** A Server's inventory read as the files a scan writes. */
export const serverFiles = (read: InventoryRead): { where: FileWhere; file: InventoryFile }[] => [
  ...(read.os ? [{ where: { kind: 'os' } as const, file: read.os }] : []),
  ...read.apps.flatMap(({ app, files }) =>
    files.map((file) => ({ where: { kind: 'release', app } as const, file })),
  ),
];

/** Discovery's `releases` fact as the apps whose live releases the inventory reads; none before discovery ran. */
export function releaseApps(fact: { value: unknown } | null): InventoryApp[] {
  if (fact === null || !Array.isArray(fact.value)) return [];
  return fact.value.flatMap((entry: unknown) => {
    const { appPath, livePath } = (entry ?? {}) as Record<string, unknown>;
    return typeof appPath === 'string' && typeof livePath === 'string' ? [{ appPath, livePath }] : [];
  });
}

/** Whether any app's live release changed since the last discovery (one seen for the first time doesn't count). */
export function releaseChanged(
  before: { value: unknown } | null,
  after: readonly { appPath: string; release: string | null }[],
): boolean {
  if (before === null || !Array.isArray(before.value)) return false;
  const was = new Map<unknown, unknown>(
    before.value.map((entry: unknown) => {
      const { appPath, release } = (entry ?? {}) as Record<string, unknown>;
      return [appPath, release];
    }),
  );
  return after.some((app) => was.has(app.appPath) && was.get(app.appPath) !== app.release);
}

/** The inventory step's end: the files and counts on the scan, the rows in the store. */
export function writeInventory(
  store: Pick<ScansStore, 'replaceInventory'>,
  scan: MonitorScan,
  inventory: ReturnType<typeof inventoryOf>,
): void {
  store.replaceInventory(inventory.items);
  scan.files = inventory.files;
  scan.packages = inventory.items.length;
  scan.private = inventory.private;
}

/** A scan done, failed or cancelled. */
export function endScan(scan: MonitorScan, now: number, error: SuiteErrorCode | null = null): void {
  scan.state = error === null ? 'done' : error === 'CANCELLED' ? 'cancelled' : 'failed';
  scan.step = null;
  scan.finishedAt = new Date(now).toISOString();
  scan.error = error === null || error === 'CANCELLED' ? null : error;
}

const codeOf = (error: unknown): SuiteErrorCode => (isSuiteError(error) ? error.code : 'INTERNAL');

/** What the runner needs of a watched Server's runtime. */
export interface ScanRuntime {
  serverId: string;
  store: MonitorStore;
  access: AccessRead | null;
  status: Pick<RuntimeStatus, 'stopped' | 'lastError'>;
  /** The scan asked for or running, until it ends. */
  scan: MonitorScan | null;
}

export interface ScanRunnerDeps {
  dataDir: string;
  events: Pick<EventBus, 'broadcast'>;
  logger: Pick<Logger, 'warn'>;
  now: () => number;
  projectRoot: (projectId: string) => string;
  privateRules: (target: MonitorScanTarget) => Promise<PrivateRules>;
  /** A watched Server's runtime; NOT_FOUND otherwise. */
  runtime: (serverId: string) => ScanRuntime;
  /** Runs the Server's scan as its next check. */
  runNow: (serverId: string) => void;
  /** The matching step (WP 16.11). */
  vulns: Pick<VulnsService, 'matchInventory'>;
}

export type ScanRunner = ReturnType<typeof createScanRunner>;

export function createScanRunner(deps: ScanRunnerDeps) {
  const projectScans = new Map<string, ScansStore & VulnsStore & { close(): void }>();
  const projectRunning = new Map<string, MonitorScan>();
  let closed = false;

  /** Writes and sends a scan as it is now; one whose store closed under it (the Server unwatched) is only sent. */
  function save(scans: ScansStore, scan: MonitorScan): void {
    try {
      scans.putScan(scan);
    } catch (error) {
      deps.logger.warn('Saving a monitor scan failed', { code: codeOf(error) });
    }
    deps.events.broadcast('monitor.scan.changed', { scan: structuredClone(scan) });
  }

  /** The inventory written, then matched: the scan's counts and diff come from the findings. */
  async function inventoryThenMatch(
    store: ScansStore,
    scan: MonitorScan,
    inventory: ReturnType<typeof inventoryOf>,
    signal: AbortSignal,
  ): Promise<void> {
    writeInventory(store, scan, inventory);
    scan.step = 'matching';
    save(store, scan);
    const matched = await deps.vulns.matchInventory(scan.target, inventory.items, signal);
    scan.counts = matched.counts;
    scan.newFindings = matched.newFindings;
    scan.fixedFindings = matched.fixedFindings;
  }

  /** A scan left running when the core stopped is cancelled. */
  function cancelStale(scans: ScansStore): void {
    for (const scan of scans.scans())
      if (scan.state === 'running') {
        endScan(scan, deps.now(), 'CANCELLED');
        scans.putScan(scan);
      }
  }

  function projectStore(projectId: string, create: boolean): (ScansStore & VulnsStore) | null {
    const open = projectScans.get(projectId);
    if (open) return open;
    const opened = openProjectScans(deps.dataDir, projectId, create);
    if (opened) {
      projectScans.set(projectId, opened);
      cancelStale(opened);
    }
    return opened;
  }

  /** Asks for a Server's scan, as its next check; one that needs the user fails at once. */
  function server(serverId: string, trigger: MonitorScan['trigger']): string {
    const rt = deps.runtime(serverId);
    if (rt.scan) return rt.scan.scanId;
    const scan = newScan({ serverId }, trigger, deps.now());
    save(rt.store, scan);
    if (rt.status.stopped !== null) {
      endScan(scan, deps.now(), rt.status.lastError ?? 'SSH_AUTH_FAILED');
      save(rt.store, scan);
    } else {
      rt.scan = scan;
      deps.runNow(serverId);
    }
    return scan.scanId;
  }

  /** A Project's scan: its lockfiles, read in the core. */
  function project(projectId: string): string {
    const running = projectRunning.get(projectId);
    if (running) return running.scanId;
    const root = deps.projectRoot(projectId);
    const scans = projectStore(projectId, true)!;
    const scan = newScan({ projectId }, 'manual', deps.now());
    projectRunning.set(projectId, scan);
    save(scans, scan);
    void (async () => {
      try {
        const files = await readProjectInventory(root);
        const rules = await deps.privateRules({ projectId });
        if (closed) return;
        const where = { kind: 'project', projectId } as const;
        const inventory = inventoryOf(
          files.map((file) => ({ where, file })),
          rules,
        );
        await inventoryThenMatch(scans, scan, inventory, new AbortController().signal);
        if (closed) return;
        endScan(scan, deps.now());
      } catch (error) {
        endScan(scan, deps.now(), codeOf(error));
        deps.logger.warn('A monitor scan failed', { projectId, code: codeOf(error) });
      } finally {
        projectRunning.delete(projectId);
      }
      if (!closed) save(scans, scan);
    })();
    return scan.scanId;
  }

  return {
    cancelStale,
    server,
    project,
    /** The scan a check of the Server runs: the one asked for, or a daily one when the last began most of a day ago. */
    pending(rt: ScanRuntime): MonitorScan | null {
      if (rt.scan) return rt.scan;
      const last = rt.store.scans()[0];
      if (last && deps.now() - Date.parse(last.startedAt) < SCAN_EVERY_MS * 0.8) return null;
      rt.scan = newScan({ serverId: rt.serverId }, 'daily', deps.now());
      save(rt.store, rt.scan);
      return rt.scan;
    },
    /** The inventory step of a Server's scan, over the check's session; the rest of its checks ran first. */
    async read(
      rt: ScanRuntime,
      scan: MonitorScan,
      session: SshSession,
      remote: MonitorRemote,
      signal: AbortSignal,
    ) {
      // The checks read access when there was none.
      const access = rt.access!;
      const read = await remote.inventory(
        session,
        { access, apps: releaseApps(rt.store.fact('releases')) },
        signal,
      );
      const rules = await deps.privateRules({ serverId: rt.serverId });
      await inventoryThenMatch(rt.store, scan, inventoryOf(serverFiles(read), rules), signal);
      endScan(scan, deps.now());
      save(rt.store, scan);
    },
    /** The check under a Server's scan failed, or was cancelled. */
    fail(rt: ScanRuntime, scan: MonitorScan, code: SuiteErrorCode): void {
      if (scan.state !== 'running') return;
      endScan(scan, deps.now(), code);
      save(rt.store, scan);
    },
    /** The target's scans: NOT_FOUND for a Server not watched or an unknown Project; null for one never scanned. */
    store(target: MonitorScanTarget): (ScansStore & VulnsStore) | null {
      if ('serverId' in target) return deps.runtime(target.serverId).store;
      deps.projectRoot(target.projectId);
      return projectStore(target.projectId, false);
    },
    /** Closes and removes the scans of every Project `exists` no longer knows; one still scanning waits. */
    sweepProjects(exists: (projectId: string) => boolean): void {
      const kept = (projectId: string) => exists(projectId) || projectRunning.has(projectId);
      for (const [projectId, scans] of projectScans)
        if (!kept(projectId)) {
          scans.close();
          projectScans.delete(projectId);
        }
      sweepMonitorProjectDirs(deps.dataDir, kept);
    },
    close(): void {
      closed = true;
      for (const scans of projectScans.values()) scans.close();
      projectScans.clear();
    },
  };
}
