import type {
  DeployEnvironmentSettings,
  DeployProjectSection,
  Project,
  ProjectEnvironment,
  RiskClass,
  Server,
  ServerArea,
  ServerCertificate,
  ServerChangeRequest,
  ServerChangeWarning,
  ServerOperation,
  ServerProbe,
} from '@suite/contracts';

import type { RootPrivilege } from '../jobs/privilege';
import type { HeaderLabel } from './header';
import type { LiveFile, ServerDns } from './read';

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

export interface AreaInput<R extends ServerChangeRequest> {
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
  /** certbot's certificates, when the area asked for them; null when certbot couldn't list them. */
  certificates?: readonly ServerCertificate[] | null;
  /** The domains the area asked to resolve, on the Server. */
  dns?: ServerDns;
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
}

/** An area's change set, in the order the job runs it (changes/script.ts). */
export interface AreaPlan {
  riskClass: RiskClass;
  operations: PlannedOperation[];
  warnings?: ServerChangeWarning[];
  /** The hosts the Server itself will reach (apt, a PPA, Let's Encrypt). */
  serverReaches?: string[];
  /**
   * The change set runs the recipe's worker or cron lines: apply refuses `recipeNotApproved` until main approved the
   * recipe that names them (§3.4, Q9).
   */
  needsApprovedRecipe?: boolean;
}

export interface AreaModule<R extends ServerChangeRequest> {
  /** The managed paths to read before planning, and what else the Server must say (AreaReads). */
  reads(request: R, environment: LinkedEnvironment | null): AreaReads;
  plan(input: AreaInput<R>): AreaPlan;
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
}

export type AreaModules = { [A in ServerArea]?: AreaModule<Extract<ServerChangeRequest, { area: A }>> };
