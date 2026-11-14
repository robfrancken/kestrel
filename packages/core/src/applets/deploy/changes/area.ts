import type {
  DeployEnvironmentSettings,
  DeployProjectSection,
  MonitorChangeDetail,
  Project,
  ProjectEnvironment,
  RiskClass,
  Server,
  ServerArea,
  ServerCertificate,
  ServerChangeRequest,
  ServerChangeWarning,
  ServerManagedState,
  ServerOperation,
  ServerProbe,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { RootPrivilege } from '../jobs/privilege';
import type { HeaderLabel } from './header';
import type { LiveFile, ServerDns } from './read';
import type { JobGuard } from './script';

// What a change-set area is (deploy Phase 2 plan §3.4): a module in areas/ that says what to read, renders its files
// and commands from the project file (or the request's own values), and, for the Server page, the files a linked
// environment expects. The engine (plan.ts) owns everything they share: the probe and `sudoRequired`, the read, the
// app's user, the headers, diffs and drift, the warnings, the rung and the hash, and the job.

/** A Project environment linked to the Server, with its recipe entry. */
export interface LinkedEnvironment {
  project: Project;
  environment: ProjectEnvironment;
  settings: DeployEnvironmentSettings;
  section: DeployProjectSection;
}

/** A file an area renders: the body under the managed header (null removes the file). */
export interface PlannedFile {
  kind: 'file';
  path: string;
  owner: string;
  group: string;
  mode: string;
  body: string | null;
  /** What the header names; the environment's own when left out (Keep live keeps the live header's). */
  label?: HeaderLabel | null;
}

/** A command runs as root; the engine adds how (sudo -n, or as it is for root). */
export type PlannedOperation =
  | PlannedFile
  | { kind: 'command'; argv: string[]; why: Extract<ServerOperation, { kind: 'command' }>['why'] }
  | Extract<ServerOperation, { kind: 'packages' }>;

export interface AreaInput<R extends ServerChangeRequest, F = undefined> {
  request: R;
  server: Server;
  probe: ServerProbe;
  privilege: RootPrivilege;
  environment: LinkedEnvironment | null;
  /** The owner of the deploy path, checked (never root, a plain user name), when the area asked for it. */
  appUser: string | null;
  /**
   * That user's home and primary group as the Server reports them, unchecked (review of #292: Supervisor sets no HOME
   * for `user=`, and a site's worker logs are its group's to read). Absent or null when not reported.
   */
  appHome?: string | null;
  appGroup?: string | null;
  /** The files the area asked for, as the Server has them. */
  live: ReadonlyMap<string, LiveFile>;
  /** What the area's `inspect` read; undefined for an area without one. */
  inspected?: F;
  /** certbot's certificates, when the area asked for them; null when certbot couldn't list them. */
  certificates?: readonly ServerCertificate[] | null;
  /** The domains the area asked to resolve, on the Server. */
  dns?: ServerDns;
  /** The secrets the area asked for that the core holds, by key, decrypted (a heartbeat's URL). */
  secrets?: ReadonlyMap<string, string>;
  /** What the Server serves, when the area asked (AreaReads.serves). */
  serves?: ServerServes;
}

/**
 * The Project environments the Server serves, through any saved record of the same machine, and the other Servers
 * linked to them (monitor applet design §4.9): a reboot names them, and says to reboot those one at a time.
 */
export interface ServerServes {
  environments: { projectId: string; environmentKey: string }[];
  siblings: { serverId: string; name: string }[];
}

/** What an area reads before it plans. */
export interface AreaReads {
  paths: string[];
  /** Its files run as the app's user (§3.3). */
  appUser: boolean;
  /** Every `<exe>-` file in the managed folders too: a site's pool under another PHP version, or any pool of one. */
  managed?: boolean;
  /** certbot's certificates (PR 11). */
  certificates?: boolean;
  /** Domains to resolve on the Server (PR 11: TLS's pre-check). */
  resolve?: string[];
  /** Every backup's service unit too: a heartbeat pings after one (deploy Phase 4 plan §3.5). */
  backupUnits?: boolean;
  /**
   * The Server's secrets the core holds that the area renders from, by their store key (`heartbeat:<slug>`): the
   * engine binds a salted digest of their values into the hash, and apply refuses `mismatch` once one has changed.
   */
  secrets?: string[];
  /**
   * What the Server serves (ServerServes): a Server-level change then asks at the strictest rung among its tags and
   * those environments, so their team floors apply (monitor applet design §4.9).
   */
  serves?: boolean;
}

/**
 * A file that holds a secret (a heartbeat's URL, deploy Phase 4 plan §3.5): never a managed path or an operation, so
 * no change set, diff, job log or record shows it. The core writes it over stdin, root's and 0600, before the job,
 * which checks it in `verify` and removes it if the job fails and it was new (changes/script.ts, jobs/secrets.ts).
 */
export interface SecretFile {
  path: string;
  text: string;
}

/**
 * A firewall change set's lockout guard (§3.5), kept in core memory with it: the engine runs `recheck` once the change
 * set is approved, over a session it opens for it, and the job arms the timed revert from `job`.
 */
export interface AreaGuard {
  /** Refuses `firewallLockout` when the rules no longer let this machine's SSH session through from where it is now. */
  recheck(session: SshSession, signal?: AbortSignal): Promise<void>;
  job: JobGuard;
}

/** An area's change set, in the order the job runs it (changes/script.ts). */
export interface AreaPlan {
  riskClass: RiskClass;
  operations: PlannedOperation[];
  warnings?: ServerChangeWarning[];
  /** The hosts the Server itself will reach (apt, a PPA, Let's Encrypt). */
  serverReaches?: string[];
  guard?: AreaGuard;
  /**
   * The change set runs the recipe's worker or cron lines: apply refuses `recipeNotApproved` until main approved the
   * recipe that names them (§3.4, Q9).
   */
  needsApprovedRecipe?: boolean;
  /** The secret files the core writes before the job. */
  secretFiles?: SecretFile[];
  /** Secret files the job removes once it has ended well (a heartbeat removed, or one that no longer follows a backup). */
  dropSecrets?: string[];
  /**
   * Values the core keeps under its own keys once the job succeeded, never before; null forgets one. A heartbeat keeps
   * a salted digest of the URL its file now holds, so a later plan can tell a URL the Server doesn't ping yet (review
   * of #416). Only an area that read secrets keeps any.
   */
  keepOnSuccess?: KeptValue[];
  /** What the change set adds for {applet.monitor}'s plan (servers/changes.ts): the packages, what stops, the units. */
  detail?: MonitorChangeDetail;
}

/** A value the core keeps once a job succeeded (AreaPlan.keepOnSuccess): never a secret itself. */
export interface KeptValue {
  key: string;
  value: string | null;
}

/** The sections of deploy.servers.state an area reads for itself. */
export type AreaSections = Partial<
  Pick<ServerManagedState, 'sites' | 'workers' | 'cron' | 'firewall' | 'certificates'>
>;

/**
 * An area module. `F` is what its `inspect` reads beyond managed files (the firewall: ufw's rules and $SSH_CONNECTION),
 * which `plan` gets as `inspected`; `plan` itself stays synchronous and reads nothing.
 */
export interface AreaModule<R extends ServerChangeRequest, F = undefined> {
  /** The managed paths to read before planning, and what else the Server must say (AreaReads). */
  reads(request: R, environment: LinkedEnvironment | null): AreaReads;
  /**
   * Reads what the area plans from beyond managed files, over the plan's session (the engine closes it): with the
   * request's Project environment, when it names one (a restore reads its live release).
   */
  inspect?(input: {
    request: R;
    environment: LinkedEnvironment | null;
    session: SshSession;
    server: Server;
    probe: ServerProbe;
    privilege: RootPrivilege;
    signal?: AbortSignal;
  }): Promise<F>;
  plan(input: AreaInput<R, F>): AreaPlan;
  /**
   * The files a linked environment expects on the Server, rendered: deploy.servers.state's `outOfDate` and `missing`.
   * Called only for an environment whose deploy path is on the Server, with its owner as the app's user.
   */
  expected?(input: {
    server: Server;
    probe: ServerProbe;
    environment: LinkedEnvironment;
    appUser: string;
    /** certbot's certificates, null when unread (no root, or certbot failed); and the managed files as they are. */
    certificates?: readonly ServerCertificate[] | null;
    live?: ReadonlyMap<string, LiveFile>;
    appHome?: string | null;
  }): PlannedFile[];
  /** Its section of deploy.servers.state, over the state's session: `root` null when the SSH user has no root. */
  state?(input: {
    session: SshSession;
    root: RootPrivilege | null;
    probe: ServerProbe;
    signal?: AbortSignal;
  }): Promise<AreaSections>;
}

export type AreaModules = {
  [A in ServerArea]?: AreaModule<Extract<ServerChangeRequest, { area: A }>, unknown>;
};
