import type {
  MonitorDisk,
  MonitorKernel,
  MonitorLogKind,
  MonitorLogSourceReason,
  MonitorPendingUpdate,
  MonitorPrivilege,
  MonitorServiceState,
  ServerProbe,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { ServerApp } from '#core/servers/server-apps';

// The remote reads' seam (monitor applet design §7, WP 16.3): what the core service (16.5) asks of a Server, and what
// each read answers, parsed and checked, never raw. The service unit-tests against a fake of MonitorRemote.

export type PackageFamily = 'apt' | 'dnf';

/** The login and what it may read (§4.2), from the shared probe and the access script. */
export interface AccessRead {
  probe: ServerProbe;
  login: string;
  privilege: MonitorPrivilege;
  groups: { adm: boolean; systemdJournal: boolean };
  tools: {
    journalctl: boolean;
    docker: boolean;
    supervisorctl: boolean;
    needrestart: boolean;
    livepatch: boolean;
  };
  family: PackageFamily | null;
  /** dnf 5's subcommands (RHEL 10, Fedora) in place of dnf 4's plugins. */
  dnf5: boolean;
  /** The kernel keeps others from hard-linking files they don't own; null when it can't be read. */
  protectedHardlinks: boolean | null;
}

/** Where a log source is read from; the core keeps it between cycles. */
export type SourceCursor =
  | {
      id: string;
      origin: 'file';
      kind: MonitorLogKind;
      path: string;
      /** Read as root, through the shared safe-read check (§4.4). */
      root: boolean;
      /** The app's `.env` for the mask on the Server, or null (shape redaction alone). */
      envFile: string | null;
      /** The byte after the last whole line read, and the file's inode then; null before the first read. */
      offset: number;
      inode: string | null;
      /** Root's source passed the check last cycle: only then is it read (and still dropped if this cycle's fails). */
      safe: boolean;
    }
  | {
      id: string;
      origin: 'journal';
      kind: 'journal';
      /** The kernel's warnings, or the watched units'. */
      kernel: boolean;
      cursor: string | null;
      /** The units the cursor was for: a changed set starts again ten minutes back. */
      units: string;
    }
  | { id: string; origin: 'docker'; kind: MonitorLogKind; container: string; since: number };

export interface CycleInput {
  session: SshSession;
  access: AccessRead;
  sources: SourceCursor[];
  /** The bytes of log text this cycle may read: 1 MiB in the background, 4 MiB while focused (§4.4). */
  budgetBytes: number;
  /** Units the user pinned, watched whether or not they are known (MON-6). */
  pinned?: string[];
  /** The apps' deploy paths (server-apps seam): sources under them may be read, wherever they are. */
  appPaths?: string[];
}

/** One health sample (§4.4 "Health"): raw counters where a rate needs the previous sample. */
export interface HealthRead {
  /** `cpu` jiffies: user, nice, system, idle, iowait, irq, softirq, steal. */
  cpu: number[] | null;
  load: [number, number, number] | null;
  processes: { running: number; total: number } | null;
  cores: number | null;
  memory: { totalKb: number; availableKb: number; swapTotalKb: number; swapFreeKb: number } | null;
  disks: MonitorDisk[];
  /** Bytes in and out per interface, except loopback and Docker's. */
  network: { iface: string; rxBytes: number; txBytes: number }[];
  /** Sectors read and written per whole disk. */
  diskIo: { device: string; readSectors: number; writeSectors: number }[];
  /** `some avg60` per resource, where the kernel has pressure stall information. */
  pressure: { cpu: number | null; memory: number | null; io: number | null };
  uptimeSeconds: number | null;
  /** The server's clock and its UTC offset in minutes. */
  clock: { epochSeconds: number; offsetMinutes: number } | null;
  topProcesses: { name: string; cpuPct: number; memPct: number }[];
  kernel: string | null;
}

export interface UnitRead {
  unit: string;
  kind: 'systemd' | 'timer';
  state: MonitorServiceState;
  load: string | null;
  sub: string | null;
  since: string | null;
  restarts: number | null;
  memoryBytes: number | null;
  /** A timer's last run, and how its unit ended. */
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastResult: 'success' | 'failed' | null;
}

export interface ServicesRead {
  /** False on a Server without systemd's list (a container's shim): only the known services, one by one. */
  listed: boolean;
  units: UnitRead[];
  supervisor: { name: string; state: MonitorServiceState; detail: string }[] | null;
  docker: { name: string; image: string; state: MonitorServiceState; status: string }[] | null;
}

/** A file source's bytes this cycle: text to parse, and where the next cycle starts. */
export interface FileChunk {
  id: string;
  /** Lines, masked on the Server; the core's redaction comes after. */
  text: string;
  /** Where the text starts in the file, the file's inode, and the offset after the last whole line read. */
  start: number;
  inode: string;
  offset: number;
  /** Bytes jumped over to stay within the budget (MON-8). */
  skippedBytes: number;
  /** The file was rotated or truncated without a `.1` to finish: lines may be missing. */
  gap: 'rotated' | 'truncated' | null;
  /** From the rotated `.1`, before the new file's own chunk. */
  rotated: boolean;
}

export interface CycleRead {
  at: string;
  health: HealthRead;
  services: ServicesRead;
  files: FileChunk[];
  /** Sources that couldn't be read this cycle, and why; their cursors stay as they were. */
  unavailable: { id: string; reason: MonitorLogSourceReason }[];
  /** Root's sources that passed this cycle's safe-read check: the next cycle reads them. */
  safe: string[];
  journal: {
    /** JSON lines as journalctl prints them, for the journal parser (16.4). */
    lines: string[];
    cursor: string | null;
    units: string;
    reset: boolean;
  } | null;
  kernelJournal: { lines: string[]; cursor: string | null; reset: boolean } | null;
  docker: { id: string; lines: string[] }[];
}

export interface UpdatesRead {
  family: PackageFamily;
  checkedAt: string;
  listsUpdatedAt: string | null;
  pending: Omit<MonitorPendingUpdate, 'firstSeenAt'>[];
  /** More than MONITOR_PENDING_MAX, or the simulation failed. */
  truncated: boolean;
  failed: boolean;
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
}

/** A log file discovery found, with whether it is there and readable as the login. */
export interface DiscoveredFile {
  kind: MonitorLogKind;
  path: string;
  label: string;
  exists: boolean;
  readable: boolean;
  /** Root's to read when the login can't: in a fixed folder (MONITOR_ROOT_LOGS). */
  rootReadable: boolean;
  /** Failed the path pattern: listed, never read. */
  unusual: boolean;
}

export interface DiscoveredApp {
  /** The app's folder (a deploy path, or an nginx root's parent), its live release, and its `.env`. */
  path: string;
  livePath: string;
  envFile: string | null;
  envReadable: boolean;
  /** From the seam, or found by nginx's root and `artisan`. */
  from: 'deploy' | 'nginx';
  projectId: string | null;
  environmentKey: string | null;
  /** The deploy path's owner: the login owning it is the app's own user (§4.2). */
  owner: string | null;
  /** Where `current` points, for a release change (§4.4 "Live release"). */
  liveRelease: string | null;
  serverNames: string[];
  tls: boolean;
}

export interface DiscoveryRead {
  os: { id: string; version: string; pretty: string; codename: string | null } | null;
  files: DiscoveredFile[];
  apps: DiscoveredApp[];
  phpFpm: string[];
}

/** The reads, over a session the caller opens and closes (§7). */
export interface MonitorRemote {
  access(session: SshSession, signal?: AbortSignal): Promise<AccessRead>;
  cycle(input: CycleInput, signal?: AbortSignal): Promise<CycleRead>;
  updates(
    session: SshSession,
    family: PackageFamily,
    access: AccessRead,
    signal?: AbortSignal,
  ): Promise<UpdatesRead>;
  discover(session: SshSession, apps: ServerApp[], signal?: AbortSignal): Promise<DiscoveryRead>;
}
