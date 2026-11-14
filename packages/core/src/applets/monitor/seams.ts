import type {
  MonitorAccess,
  MonitorDisk,
  MonitorLogKind,
  MonitorLogLevel,
  MonitorLogSourceReason,
  MonitorPackageFamily,
  MonitorPendingUpdate,
  MonitorService,
  MonitorUpdates,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { ServerApp } from '#core/servers/server-apps';
import type { DiscoveredLogSource } from './store';

// Monitor applet design §7: the seams between 16.3 (the remote reads), 16.4 (the log parsers) and 16.5 (this service),
// so the three are built in parallel. §7 fixes the methods; the data shapes below are what this service consumes,
// written as close to the contract's types as the reads allow. 16.3 and 16.4 implement them; the service's tests use
// fakes. Every value here is already checked and capped by the reader: the service stores it as it comes.

/** What the login can read (§4.2), from the access check. */
export interface AccessRead extends Omit<MonitorAccess, 'helper'> {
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

export interface CycleRead {
  health: HealthRead;
  services: ServiceRead[];
  chunks: LogChunk[];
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

/** Discovery (§4.4): the log sources, the units worth watching, and each app's live release. */
export interface DiscoveryRead {
  sources: (DiscoveredLogSource & { appRoot: string | null })[];
  knownUnits: string[];
  releases: { appPath: string; release: string | null }[];
}

export interface MonitorRemote {
  access(session: SshSession, signal?: AbortSignal): Promise<AccessRead>;
  cycle(
    input: { session: SshSession; access: AccessRead; sources: SourceCursor[]; budgetBytes: number },
    signal?: AbortSignal,
  ): Promise<CycleRead>;
  updates(
    session: SshSession,
    family: 'apt' | 'dnf',
    access: AccessRead,
    signal?: AbortSignal,
  ): Promise<UpdatesRead>;
  discover(session: SshSession, apps: ServerApp[], signal?: AbortSignal): Promise<DiscoveryRead>;
}

/** One parsed line (§4.5), before redaction. `at` null: the line had no readable time. */
export interface ParsedEntry {
  at: number | null;
  level: MonitorLogLevel;
  message: string;
  detail: string | null;
  /** An access line: its status and response time, for the request metrics. */
  http?: { status: number; seconds: number | null };
  /** An sshd login (auth.log): for newLoginAddress. */
  login?: { user: string; address: string; accepted: boolean };
}

/** A parser's state across chunks: an entry still open at the end of one (a stack trace). Opaque to the service. */
export type ParserCarry = Readonly<Record<string, unknown>>;

export interface ParseContext {
  year: number;
  offsetMinutes: number;
  appRoot: string | null;
}

/** An error line's group (§4.5): `key` is 32 hex characters. */
export interface Fingerprint {
  key: string;
  title: string;
  culprit: string | null;
  release: string | null;
}

export interface LogPipeline {
  parse(
    kind: MonitorLogKind,
    text: string,
    carry: ParserCarry | null,
    ctx: ParseContext,
  ): { entries: ParsedEntry[]; carry: ParserCarry | null };
  redact(entry: ParsedEntry, kind: MonitorLogKind): ParsedEntry;
  fingerprint(entry: ParsedEntry, kind: MonitorLogKind, appRoot: string | null): Fingerprint | null;
}
