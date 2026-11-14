import type { MonitorAccessSource, MonitorLogKind } from '@suite/contracts';

// The remote reads' own shapes (monitor applet design §4.4, WP 16.3), behind the seam the service consumes
// (../seams.ts): what the access script and discovery found before they become AccessRead and DiscoveryRead, and the
// cursor each kind of source keeps between cycles, which the store holds as JSON without reading it.

export type PackageFamily = 'apt' | 'dnf';

/** The access script: the login, its groups, the tools there, dnf's major version and the kernel's hard links. */
export interface LoginRead {
  login: string;
  groups: { adm: boolean; systemdJournal: boolean };
  tools: {
    journalctl: boolean;
    docker: boolean;
    supervisorctl: boolean;
    needrestart: boolean;
    livepatch: boolean;
    aptGet: boolean;
    dnf: boolean;
  };
  dnf5: boolean;
  protectedHardlinks: boolean | null;
  /** needrestart's dpkg version, when it is installed and dpkg says (remote/needrestart.ts judges it). */
  needrestartVersion: string | null;
  /** The monitor login's read helper, when sudo lets this login run it (WP 16.14), and the logs it may read. */
  helper: ReadHelper | null;
}

/** The read helper a login can run, and the root-only logs its sources file lists. */
export interface ReadHelper {
  sources: MonitorAccessSource[];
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
  from: 'deploy' | 'nginx';
  /** The deploy path's owner: the login owning it is the app's own user (§4.2). */
  owner: string | null;
  /** Where `current` points (§4.4 "Live release"). */
  liveRelease: string | null;
}

/** A site nginx serves (server observability: site checks): its name, and how it is reached on the Server. */
export interface DiscoveredSite {
  name: string;
  tls: boolean;
  port: number;
}

export interface Discovery {
  files: DiscoveredFile[];
  apps: DiscoveredApp[];
  sites: DiscoveredSite[];
  /** Installed units worth watching: the known services (KNOWN_UNITS), and any that failed. */
  units: string[];
}

/** A file source's cursor: the byte after the last whole line read, and the file's inode then. */
export interface FileState {
  offset: number;
  inode: string;
}

/** A journal source's cursor, with the set of units it was taken for: another set starts ten minutes back. */
export interface JournalState {
  cursor: string;
  units: string;
}

/** A Docker source's cursor: the Server's time of the last read, in epoch seconds. */
export interface DockerState {
  since: number;
}
