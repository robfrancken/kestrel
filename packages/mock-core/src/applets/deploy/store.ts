import type {
  BackupEngine,
  DeployCiKeyPlace,
  DeployCiPlan,
  DeployHealthCheck,
  DeployHistoryEntry,
  DeployLockState,
  DeployMigrate,
  DeployRelease,
  DeployRun,
  DeployRunServerState,
  DeploySmokeCheck,
  DeployStrategy,
  MonitorAccessSource,
  ServerAudit,
  ServerBackupDump,
  ServerHeartbeatPing,
  ServerChangeSet,
  ServerJob,
  ProvisionModuleId,
  ProvisionPlan,
  ProvisionProfile,
  ProvisionRun,
  SmokeRun,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { MockState } from '#mock-core/runtime/state';
import type { FakeMachine } from './machine';

// The deploy applet's state in the mock: this machine's runs (in memory, like the code applet's run history) and what
// each fake Server holds at each deploy path (deploy applet design §3.3): releases, the team's history and the lock.

/** The server lock (`<meta>/lock/owner.json`, §3.7). `ownerGone`: another machine's deploy whose process is gone. */
export interface FakeLock {
  deployId: string;
  by: string;
  state: DeployLockState;
  since: string;
  ownerGone: boolean;
}

/** One deploy path on one Server. */
export interface FakeDeployFolder {
  releases: DeployRelease[]; // newest first
  history: DeployHistoryEntry[]; // newest first
  lock: FakeLock | null;
  /** The migrations the database behind this path has run. */
  ranMigrations: Set<string>;
  /** Whether shared/.env exists. */
  env: boolean;
  /** The .env file's keys and values (deploy Phase 2 plan §3.6): the mock's only copy, never sent back. */
  envValues: Map<string, string>;
  /** The keys and values when each release went live, for deploy.env.changedSince. */
  envSnapshots: Map<string, Map<string, string>>;
  /** The deploy key's public half, once created; and whether the git host's key is trusted. */
  repoKey: { publicKey: string; fingerprint: string; comment: string } | null;
  hostKnown: boolean;
}

/** A change set the Server page planned (§3.1): what applying it changes on the fake Server. */
export interface ChangeRecord {
  changeSet: ServerChangeSet;
  /** Changes the fake Server once the job's files and commands succeeded. */
  effect: () => void;
  /** Workers and cron run the recipe's lines: applying needs main's approval of them (§5.2). */
  needsApproval: { projectId: string; environmentKey: string } | null;
  /** What the hash bound without showing it (deploy Phase 4 plan §3.5, a heartbeat's URL), and how to take it again. */
  bound?: { digest: string; now: () => Promise<string> };
  /** Deploy Phase 3 plan §3.5: no fresh session gets through, so the timed revert restores sshd. */
  revertAtGuard?: boolean;
  /** Called once the job ended, whichever way: a provisioning run starts its next change set (§3.3). */
  onFinished?: (job: ServerJob) => void;
  /** Called when the job's state changes, so a provisioning run follows its guard. */
  onChanged?: (job: ServerJob) => void;
}

/**
 * What a fake Server holds for provisioning (deploy Phase 3 plan §3.1, §3.4): its release, packages, users, sshd,
 * swap and clock, the provisioning login's `authorized_keys` lines, and the profile its last complete run applied.
 */
export interface FakeHost {
  os: { id: string; version: string; pretty: string };
  systemd: boolean;
  apt: boolean;
  packages: Set<string>;
  /** Users with their uid, and whether they can run anything as root. */
  users: Map<string, { uid: number; sudo: boolean }>;
  /** The owner of /var/www. */
  wwwOwner: string;
  /** /etc/ssh/<exe>-keys/<user>, as sshd reads it once the keys drop-in is in. */
  keys: Map<string, string[]>;
  sshd: { passwordLogin: boolean; rootLogin: 'yes' | 'prohibit-password' | 'no'; matchBlocks: boolean };
  swapKb: number;
  memoryKb: number;
  rootFs: string;
  timezone: string;
  ntp: boolean;
  composer: boolean;
  nodeMajor: number | null;
  loginKeys: string[];
  profile: ProvisionProfile | null;
  /** The `user` step's guard never sees a fresh session (the scenario's lockout-1). */
  lockout: boolean;
  /** The monitor login the `monitorAccess` area made (2.60.0): its keys and the logs its helper may read. */
  monitorAccess: { keys: string[]; sources: MonitorAccessSource[] } | null;
}

/** A provisioning plan, kept until it is applied or discarded. */
export interface ProvisionPlanRecord {
  plan: ProvisionPlan;
  /** Each change set's effect on the fake Server, by change set id. */
  effects: Map<string, () => void>;
}

/** A provisioning run (§3.3): its modules' change sets, applied one job at a time. */
export interface ProvisionRecord {
  run: ProvisionRun;
  seq: number;
  plan: ProvisionPlanRecord;
  /** The change sets still to run, in order, the running one first; resume plans them again. */
  queue: { module: ProvisionModuleId; changeSet: ServerChangeSet }[];
  /** The window that applied the plan (null for a seeded run): its jobs' output goes there. */
  origin: OriginPort | null;
  /** The job running now, for cancel. */
  jobId: string | null;
}

/** A server change job (§3.1), played on timers like a run. */
export interface JobRecord {
  job: ServerJob;
  seq: number;
  origin: OriginPort | null;
  readonly watchers: Map<string, OriginPort>;
  readonly timers: Set<ReturnType<typeof setTimeout>>;
  log: string;
  effect: () => void;
  onFinished?: (job: ServerJob) => void;
  onChanged?: (job: ServerJob) => void;
}

/** The recipe one environment runs: overrides applied, and `repository` and `migrate` defaulted from the facts. */
export interface ResolvedRecipe {
  strategy: DeployStrategy;
  repository: string | null;
  php: string | null;
  keepReleases: number;
  shared: string[];
  build: string[];
  migrate: DeployMigrate | null;
  beforeSwitch: string[];
  afterSwitch: string[];
  healthCheck: DeployHealthCheck | null;
  timeoutMinutes: number;
  steps: string[];
  /** Deploy Phase 4 plan §3.1.1: the smoke checks, which main approves with the rest. */
  smoke: DeploySmokeCheck[];
}

/**
 * One Server's leg of a run (deploy Phase 2 plan §3.7): the migrate Server's first. A run on one Server has one leg,
 * and its `servers` stays empty; a run on several shows each leg there.
 */
export interface RunLeg {
  serverId: string;
  serverName: string;
  migrate: boolean;
  state: DeployRunServerState;
  releaseId: string | null;
  previousReleaseId: string | null;
  failedStep: string | null;
  revertedTo: string | null;
  live: boolean;
}

export interface RunRecord {
  run: DeployRun;
  /** Insertion order, for runs that started in the same millisecond. */
  seq: number;
  /** The migrate Server: the only one, or the one that runs migrations. */
  serverId: string;
  /** Every Server's leg, the migrate Server's first. */
  legs: RunLeg[];
  /** What notifications and links name: the Project, its project-file name and the environment. */
  labels: { project: string; linkProject: string; environment: string };
  recipe: ResolvedRecipe;
  /** The environment's branch, which the plan compares the ref with. */
  environmentBranch: string;
  /** The window that started the run; null for a seeded one. Events to a closed window go nowhere. */
  origin: OriginPort | null;
  /** Windows that called deploy.runs.watch. */
  readonly watchers: Map<string, OriginPort>;
  /** Everything the run printed: what deploy.runs.log serves. */
  log: string;
  readonly timers: Set<ReturnType<typeof setTimeout>>;
  /** deploy.approve is waiting on the ladder. */
  approving: boolean;
  /** The timeline has the run's start entry. */
  recorded: boolean;
  /** The migrations this run's `migrate` step runs. */
  pending: string[];
  /** The step a mock ref makes fail (`mock/fail-build`, `mock/fail-health`), or `fetch` without a repository. */
  failAt: string | null;
  /** `mock/fail-preview`: the migration preview fails, and the plan says so (§3.5). */
  previewFails: boolean;
}

export interface DeployStore {
  readonly runs: Map<string, RunRecord>;
  readonly folders: Map<string, FakeDeployFolder>;
  /** This machine's last successful deploy recipe per Project environment, for the plan's recipeChanged. */
  readonly lastRecipes: Map<string, string>;
  /**
   * The recipes main's "Run a program?" box approved (deploy.recipe.approve), per Project environment and recipe as it
   * will run: `<projectId>\0<environmentKey>\0<recipe identity>`.
   */
  readonly approvedRecipes: Set<string>;
  seq: number;
  /** Each fake Server's machine, for the Server page (deploy Phase 2 plan §3.2). */
  readonly machines: Map<string, FakeMachine>;
  readonly changeSets: Map<string, ChangeRecord>;
  readonly jobs: Map<string, JobRecord>;
  /** Provisioning (deploy Phase 3 plan §3): each fake Server's host facts, the plans and the runs. */
  readonly hosts: Map<string, FakeHost>;
  readonly provisionPlans: Map<string, ProvisionPlanRecord>;
  readonly provisions: Map<string, ProvisionRecord>;
  /** Deploy Phase 4 plan §3: smoke runs, each Server's last audit, the log follows, and the timers on each Server. */
  readonly smokeRuns: Map<string, SmokeRun>;
  readonly audits: Map<string, ServerAudit>;
  readonly follows: Map<string, FollowRecord>;
  readonly timers: Map<string, ServerTimers>;
  /** The heartbeat URLs set per Server and slug: the mock's only copy, never sent back. */
  readonly heartbeatUrls: Map<string, string>;
  /**
   * Push-to-deploy's plans (with the key pair they made), and the keys installed per Project environment and Server or
   * jump host login (`jump:<user>@<host>:<port>`).
   */
  readonly ciPlans: Map<string, CiPlanRecord>;
  readonly ciKeys: Map<string, CiKeyRecord>;
}

/** A followed log: the window it goes to, and the timer that sends its lines. */
export interface FollowRecord {
  origin: OriginPort;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface FakeBackup {
  engine: BackupEngine;
  database: string;
  /** A SQLite backup's file (2.67.0). */
  path: string | null;
  schedule: string;
  keep: number;
  lastRun: { at: string; ok: boolean } | null;
  dumps: ServerBackupDump[];
  /** The dumps restores took first, newest first (2.67.0): no retention removes them. */
  beforeRestore: ServerBackupDump[];
}

export interface FakeHeartbeat {
  every: number | null;
  after: string | null;
  /** The last ping the fake Server sent (2.63.0): its backup's, or a test ping. */
  lastPing?: ServerHeartbeatPing;
}

/** The backup and heartbeat timers a Server has (deploy Phase 4 plan §3.4, §3.5). */
export interface ServerTimers {
  backups: Map<string, FakeBackup>;
  heartbeats: Map<string, FakeHeartbeat>;
  /** The dumps a plain remove left in each backup's folder, until a purge removes the folder. */
  kept: Map<string, ServerBackupDump[]>;
}

/** A CI plan and the key pair it made: the private half lives only here, until apply hands it over or the plan goes. */
export interface CiPlanRecord {
  plan: DeployCiPlan;
  privateKey: string | null;
  recipeHash: string;
  /** The approval's target: the environment's Servers and path. */
  label: string;
}

export interface CiKeyRecord {
  fingerprint: string;
  keyPlace: DeployCiKeyPlace;
  recipeHash: string;
  /** Where the workflow file was written, once it was. */
  workflowWritten: boolean;
}

const stores = new WeakMap<MockState, DeployStore>();

export function stopTimers(record: Pick<RunRecord, 'timers'>): void {
  for (const timer of record.timers) clearTimeout(timer);
  record.timers.clear();
}

/** The mock's deploy state; the first use registers its clean-up with the mock's lifecycle. */
export function deployStore(mock: MockState): DeployStore {
  let store = stores.get(mock);
  if (!store) {
    const created: DeployStore = {
      runs: new Map(),
      folders: new Map(),
      lastRecipes: new Map(),
      approvedRecipes: new Set(),
      seq: 0,
      machines: new Map(),
      changeSets: new Map(),
      jobs: new Map(),
      hosts: new Map(),
      provisionPlans: new Map(),
      provisions: new Map(),
      smokeRuns: new Map(),
      audits: new Map(),
      follows: new Map(),
      timers: new Map(),
      heartbeatUrls: new Map(),
      ciPlans: new Map(),
      ciKeys: new Map(),
    };
    store = created;
    stores.set(mock, created);
    // A closed window stops watching; the run itself goes on, as it does on the server.
    mock.lifecycle.released.push((origin) => {
      for (const record of [...created.runs.values(), ...created.jobs.values()])
        record.watchers.delete(origin.id);
      // A follow ends with its window.
      for (const [followId, follow] of created.follows)
        if (follow.origin.id === origin.id) {
          if (follow.timer) clearTimeout(follow.timer);
          created.follows.delete(followId);
        }
    });
    mock.lifecycle.closed.push(() => {
      for (const record of [...created.runs.values(), ...created.jobs.values()]) stopTimers(record);
      for (const follow of created.follows.values()) if (follow.timer) clearTimeout(follow.timer);
      created.follows.clear();
    });
  }
  return store;
}

const folderKey = (serverId: string, path: string): string => `${serverId}\u0000${path}`;

/** What the Server holds at `path`: empty until a deploy (or the deploy scenario) puts something there. */
export function deployFolder(mock: MockState, serverId: string, path: string): FakeDeployFolder {
  const { folders } = deployStore(mock);
  const key = folderKey(serverId, path);
  let folder = folders.get(key);
  if (!folder) {
    folder = {
      releases: [],
      history: [],
      lock: null,
      ranMigrations: new Set(),
      env: false,
      envValues: new Map(),
      envSnapshots: new Map(),
      repoKey: null,
      hostKnown: false,
    };
    folders.set(key, folder);
  }
  return folder;
}

export const currentRelease = (folder: FakeDeployFolder): DeployRelease | null =>
  folder.releases.find((release) => release.current) ?? null;

/** Where this machine last deployed a Project environment from. */
export const environmentKeyOf = (projectId: string, environmentKey: string): string =>
  `${projectId}\u0000${environmentKey}`;
