import type {
  MonitorAccess,
  MonitorDisk,
  MonitorLogSourceReason,
  MonitorPackageFamily,
  MonitorPendingUpdate,
  MonitorRuleId,
  MonitorSampleValue,
  MonitorService,
  MonitorSeverity,
  MonitorUpdates,
  MonitorWatcherConfig,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { ServerApp } from '#core/servers/server-apps';
import type { InventoryFile } from './inventory/types';
import type { DiscoveredSite, ReadHelper } from './remote/types';
import type { DiscoveredLogSource } from './store';

// Monitor applet design §7: the seam between 16.3 (the remote reads) and 16.5 (this service), so the two are built in
// parallel. §7 fixes the methods; the data shapes below are what this service consumes, written as close to the
// contract's types as the reads allow. 16.3 implements them; the service's tests use fakes. Every value here is
// already checked and capped by the reader: the service stores it as it comes. The log pipeline's seam (16.4) is
// packages/core/src/logs/types.ts, which the service imports.

/**
 * What the login can read (§4.2), from the access check. `helper`: the monitor login's read helper when sudo lets this
 * login run it (Phase 2, WP 16.14), with the root-only logs it may read; a login with no sudo of its own reads as root
 * through it.
 */
export interface AccessRead extends Omit<MonitorAccess, 'helper'> {
  helper: ReadHelper | null;
  family: MonitorPackageFamily;
  os: { id: string; version: string; pretty: string } | null;
  tools: { journalctl: boolean; docker: boolean; supervisorctl: boolean; needrestart: boolean };
}

/** Health in one read (§4.4). Counters are since boot; the service turns two reads into rates. */
export interface HealthRead {
  /** The server's own clock, epoch milliseconds, and its UTC offset (§4.5 times without one use it). */
  serverTime: number;
  offsetMinutes: number;
  uptimeSeconds: number | null;
  kernel: string | null;
  cores: number | null;
  memoryBytes: number | null;
  memAvailableBytes: number | null;
  swapTotalBytes: number | null;
  swapFreeBytes: number | null;
  load1: number | null;
  procs: number | null;
  /** `some avg60` of /proc/pressure, in %. */
  pressure: { cpu: number | null; memory: number | null; io: number | null };
  disks: MonitorDisk[];
  cpu: { busy: number; iowait: number; steal: number; total: number } | null; // jiffies
  net: { name: string; rx: number; tx: number }[]; // bytes
  io: { read: number; write: number } | null; // sectors of 512 bytes
  topProcesses: { name: string; cpuPct: number; memPct: number }[];
  virtualization: string | null;
  timeSynced: boolean | null;
}

/** A service as the check read it; whether it is watched and its sources are the service's to decide. */
export type ServiceRead = Omit<MonitorService, 'pinned' | 'watched' | 'logSourceIds'>;

/** Where reading a source reached: the reader's own cursor, which the store keeps as JSON. */
export interface SourceCursor {
  source: Pick<DiscoveredLogSource, 'id' | 'kind' | 'origin' | 'locator' | 'root'>;
  cursor: unknown;
}

/** A source's new text in one cycle. A gap means rotation or the budget lost lines in between. */
export interface LogChunk {
  sourceId: string;
  text: string;
  cursor: unknown;
  skippedBytes: number;
  /** The first read of a source (its last 256 KiB): stored, never notified line by line (§4.11). */
  backfill: boolean;
}

/**
 * A site check the cycle runs (server observability, WP 16.22): a site nginx serves, how it is reached on the Server,
 * the path, the status it expects instead of any 2xx or 3xx, and the Project whose project file set it (null: `/`).
 */
export interface SiteCheck {
  name: string;
  path: string;
  tls: boolean;
  port: number;
  expect: number | null;
  projectId: string | null;
}

/** A site check's answer: the HTTP status (0 when nothing answered within 10 s) and the time it took, in ms. */
export interface SiteAnswer {
  name: string;
  path: string;
  status: number;
  ms: number;
}

export interface CycleRead {
  health: HealthRead;
  services: ServiceRead[];
  chunks: LogChunk[];
  /** The site checks' answers (server observability), in the order asked. */
  sites?: SiteAnswer[];
  /**
   * Sources the cycle couldn't read, and why (16.3): a file gone, root's that failed the safe-read check this cycle, a
   * locator the reader refuses. Each stays unavailable, its cursor kept, until discovery lists it readable again.
   */
  unavailable?: { sourceId: string; reason: MonitorLogSourceReason }[];
}

/** The updates check (§4.4): MonitorUpdates without what the service adds. */
export interface UpdatesRead extends Omit<MonitorUpdates, 'checkedAt' | 'pending' | 'copyCommand'> {
  pending: Omit<MonitorPendingUpdate, 'firstSeenAt'>[];
  copyCommand: string | null;
}

/**
 * Discovery (§4.4): the log sources, the units worth watching, and each app's live release: its folder, where the
 * release runs (`<path>/current`, or the folder), and where `current` points (a change triggers a lockfile rescan).
 */
export interface DiscoveryRead {
  sources: (DiscoveredLogSource & { appRoot: string | null })[];
  knownUnits: string[];
  releases: { appPath: string; livePath: string; release: string | null }[];
  /** The sites nginx serves (server observability), each name once, with TLS and its port. */
  sites: DiscoveredSite[];
}

/** An app whose live release the inventory reads: its folder, and where the release runs. */
export interface InventoryApp {
  appPath: string;
  livePath: string;
}

/**
 * The inventory (§4.6 step 1, Phase 2): the OS's packages (null on a system OSV can't be asked about by name), and
 * the lockfiles at the top of each app's live release, by the app's name, each parsed.
 */
export interface InventoryRead {
  os: InventoryFile | null;
  apps: { app: string; files: InventoryFile[] }[];
}

/** An alert the monitor watcher fired (§4.10, WP 16.20): times in epoch ms; `sentAt` and `via` null when not sent. */
export interface WatcherAlert {
  ruleId: Extract<
    MonitorRuleId,
    'serviceDown' | 'disk' | 'kernel' | 'securityUpdates' | 'certificate' | 'siteDown'
  >;
  subject: string | null;
  severity: MonitorSeverity;
  state: 'firing' | 'resolved';
  firedAt: number;
  sentAt: number | null;
  via: 'webhook' | 'email' | null;
  size: number;
  title: string;
}

/**
 * The monitor watcher as the Server has it (§4.10, WP 16.20): its login and sendmail there; each managed file
 * `absent`, `foreign`, or its header's hash and its body's; its config; when it last ran (epoch ms); what it fired;
 * and its samples after the `since` asked (epoch seconds, oldest first).
 */
export interface WatcherRead {
  user: boolean;
  sendmail: boolean;
  /** The sendmail there needs privileges the watcher runs without (setuid, setgid, or Postfix's postdrop). */
  sendmailPrivileged: boolean;
  files: { path: string; state: 'absent' | 'foreign' | { header: string; body: string } }[];
  config: MonitorWatcherConfig | null;
  lastRunAt: number | null;
  alerts: WatcherAlert[];
  samples: { at: number; values: MonitorSampleValue[] }[];
}

export interface MonitorRemote {
  access(session: SshSession, signal?: AbortSignal): Promise<AccessRead>;
  cycle(
    input: {
      session: SshSession;
      access: AccessRead;
      sources: SourceCursor[];
      budgetBytes: number;
      /** The units the user pinned (the Server's prefs): read in detail like the known ones. */
      pinned: readonly string[];
      /** The site checks to run (server observability), as discovery and the linked Projects set them. */
      sites?: readonly SiteCheck[];
    },
    signal?: AbortSignal,
  ): Promise<CycleRead>;
  updates(
    session: SshSession,
    family: 'apt' | 'dnf',
    access: AccessRead,
    signal?: AbortSignal,
  ): Promise<UpdatesRead>;
  discover(session: SshSession, apps: ServerApp[], signal?: AbortSignal): Promise<DiscoveryRead>;
  inventory(
    session: SshSession,
    input: { access: AccessRead; apps: readonly InventoryApp[] },
    signal?: AbortSignal,
  ): Promise<InventoryRead>;
  /** The monitor watcher (Phase 3), and its samples after `since` (epoch seconds). */
  watcher(session: SshSession, since: number, signal?: AbortSignal): Promise<WatcherRead>;
}
