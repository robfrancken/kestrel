import type { Readable } from 'node:stream';

import type {
  DeployBinding,
  DeployCommit,
  DeployHealthCheck,
  DeployHistoryEntry,
  DeployLockedData,
  DeployMigrate,
  DeployStrategy,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

// The seam between the runner (WP 15.2) and the deploy service (WP 15.3), fixed by the Phase 1 plan §3 (deploy applet
// design §3.4 and §6). A stage is one detached bash script on the server. The service builds it with buildStageScript,
// starts it with DeployRunner.start, and turns the StageEvents into run records, plans and window events.

/**
 * `activate` switches one Server. Several Servers run it as two stages (deploy Phase 2 plan §3.7): `preswitch` runs
 * migrate and the before-switch lines and keeps the lock `activating`, and `switch` goes on from the switch once every
 * Server's preswitch is ok.
 */
export type StageName = 'prepare' | 'activate' | 'preswitch' | 'switch' | 'rollback' | 'script';

/**
 * The recipe as the service resolved it for one environment: the environment's overrides applied, `repository` and
 * `migrate` defaulted from the Project's facts, and `php` and `healthCheck` as they will run.
 */
export interface ResolvedRecipe {
  repository: string;
  php: string | null;
  keepReleases: number;
  shared: readonly string[];
  build: readonly string[];
  migrate: DeployMigrate | null;
  beforeSwitch: readonly string[];
  afterSwitch: readonly string[];
  healthCheck: DeployHealthCheck | null;
  timeoutMinutes: number;
  steps: readonly string[];
}

/** Everything a stage script inserts. The builder shell-quotes each value; none is trusted to be safe on its own. */
export interface StageInput {
  stage: StageName;
  deployId: string; // DEPLOY_ID_PATTERN
  marker: string; // 32 hex characters, random per stage
  path: string; // the environment's path (DeployPathSchema)
  strategy: DeployStrategy;
  recipe: ResolvedRecipe;
  environmentKey: string;
  branch: string;
  ref: string; // prepare and script: what to deploy (a branch, tag or SHA); rollback: the release id
  releaseId: string | null; // activate, preswitch, switch and rollback: the release to switch to
  sha: string | null; // activate, preswitch and switch: the prepared SHA; an upload's prepare: the commit uploaded
  by: string; // who deploys (D12)
  startedAt: string; // the run's start, for the server's history line
  migrationCount: number; // activate and switch: how many migrations the plan showed, for the release's metadata (0 where `migrate` is false)
  /**
   * Whether this Server runs migrations (deploy Phase 2 plan §3.7): false on every Server of an environment but the
   * migrate one, so its stages neither preview migrations (prepare) nor run them (preswitch). Absent means true, as for
   * an environment's only Server; preswitch and switch, which only several Servers run, refuse it absent.
   */
  migrate?: boolean;
  /**
   * The upload source (deploy Phase 2 plan PR 18): a releases prepare unpacks `<runDir>/release.tar`, which the core
   * sent (DeployRunner.uploadArchive), instead of fetching. Its size and SHA-256 as the core counted them, which the
   * stage checks before unpacking, and the commits the core listed, which the stage reports as a fetch would.
   */
  upload?: StageUpload;
}

/** What an upload's prepare is told of the archive in its run folder. */
export interface StageUpload {
  bytes: number;
  sha256: string;
  commits: { commit: DeployCommit; commits: DeployCommit[]; more: number };
}

/** A script ready to upload: `text` goes to `<runDir>/<stage>.sh` and runs with `path` as its working directory. */
export interface StageScript {
  stage: StageName;
  deployId: string;
  runDir: string;
  path: string;
  metaDir: string;
  marker: string;
  text: string;
}

export type StageStepState = 'running' | 'ok' | 'failed' | 'skipped' | 'cancelled';

/** How a stage ended (`<stage>.status`, and the log's last event). */
export interface StageOutcome {
  result: 'ok' | 'failed' | 'cancelled' | 'timeout' | 'locked';
  failedStep: string | null;
  exitCode: number | null;
  revertedTo: string | null; // the health check failed and `current` went back to this release
  live: boolean; // `switch` ran and its release stayed live
}

export interface StageMigrations {
  driver: string | null;
  pending: { name: string; statements: { sql: string; bindings: DeployBinding[] }[] }[];
  tableMissing: boolean;
  error: string | null;
}

export type StageEvent =
  | { type: 'step'; id: string; state: StageStepState; at: string; exitCode: number | null }
  | { type: 'release'; releaseId: string; sha: string; previousReleaseId: string | null }
  | { type: 'commits'; commit: DeployCommit; commits: DeployCommit[]; more: number }
  | { type: 'upload'; bytes: number }
  | ({ type: 'migrations' } & StageMigrations)
  | { type: 'output'; stepId: string | null; text: string }
  | { type: 'stage'; outcome: StageOutcome };

/** A release folder's metadata (`<meta>/releases/<id>.json`); null fields for a folder {brand} didn't write. */
export interface ReleaseMeta {
  releaseId: string;
  sha: string | null;
  branch: string | null;
  deployId: string | null;
  by: string | null;
  preparedAt: string | null;
  activatedAt: string | null;
  migrationsRan: number;
}

/** A lock's owner as DEPLOY_LOCKED reports it (without its `reason`), plus what the server knows. */
export type ServerLock = Omit<DeployLockedData, 'reason'> & {
  pid: number | null;
  alive: boolean;
  releaseId: string | null;
  /**
   * Deploy Phase 2 plan §3.7: an `activating` lock whose preswitch ended ok and whose switch hasn't started. Its process
   * is gone, but its run waits at the barrier for the other Servers. Absent means no.
   */
  waiting?: boolean;
};

/** What the server's metadata folder says (deploy.releases.list, lock checks, re-attach). */
export interface ServerDeployState {
  current: string | null; // the release `current` points to (`releases` strategy)
  releases: ReleaseMeta[]; // newest first
  lock: ServerLock | null; // this strategy's lock, the one a lock break or a discard acts on
  /**
   * The other strategy's lock at the same path (layout.ts otherStrategy): a deploy waits while it is held, and never
   * breaks or removes it, since it belongs to the other strategy's folder.
   */
  otherLock: ServerLock | null;
  history: DeployHistoryEntry[]; // newest first, at most DEPLOY_HISTORY_MAX
}

export interface StageHandle {
  pid: number;
  /** Ends after the `stage` event, read from `<stage>.status` when the log lacks it (a hard kill). */
  events: AsyncIterable<StageEvent>;
  /** Log bytes consumed so far: attach's fromOffset after a dropped connection. */
  offset(): number;
  /** TERM to the stage's process group, KILL after 10 s, then cleanup if its trap didn't run. */
  cancel(): Promise<void>;
}

export interface DeployRunner {
  /**
   * Writes the script into its run folder without starting it (deploy Phase 2 plan §3.7: every switch script goes up
   * while the preswitches run), so that `start` with `uploaded` only launches it.
   */
  upload(input: { session: SshSession; script: StageScript; signal?: AbortSignal }): Promise<void>;
  /**
   * The upload source (deploy Phase 2 plan PR 18): streams `archive` into `<runDir>/release.tar` on the Server, the run
   * folder made as a script's is, before the prepare script that unpacks it is built. A failed upload leaves no run
   * folder behind.
   */
  uploadArchive(input: {
    session: SshSession;
    runDir: string;
    archive: Readable;
    signal?: AbortSignal;
  }): Promise<void>;
  start(input: {
    session: SshSession;
    script: StageScript;
    signal?: AbortSignal;
    uploaded?: boolean;
  }): Promise<StageHandle>;
  attach(input: {
    session: SshSession;
    runDir: string;
    stage: StageName;
    fromOffset: number;
  }): Promise<StageHandle>;
  read(input: { session: SshSession; path: string; strategy: DeployStrategy }): Promise<ServerDeployState>;
  /**
   * After a hard kill or a discarded plan: removes the run's unfinished release and releases its lock, if it holds it.
   * With `lock` (a lock break, review of #154), only while the lock is still exactly that one, the same deploy in the
   * same state since the same time: otherwise nothing is removed and it resolves false.
   */
  cleanup(input: {
    session: SshSession;
    path: string;
    strategy: DeployStrategy;
    deployId: string;
    releaseId: string | null;
    lock?: Pick<DeployLockedData, 'state' | 'since'>;
  }): Promise<boolean>;
}
