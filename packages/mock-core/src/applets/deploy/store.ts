import type {
  DeployHealthCheck,
  DeployHistoryEntry,
  DeployLockState,
  DeployMigrate,
  DeployRelease,
  DeployRun,
  DeployStrategy,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import type { MockState } from '#mock-core/runtime/state';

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
}

export interface RunRecord {
  run: DeployRun;
  /** Insertion order, for runs that started in the same millisecond. */
  seq: number;
  serverId: string;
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
}

const stores = new WeakMap<MockState, DeployStore>();

export function stopTimers(record: RunRecord): void {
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
    };
    store = created;
    stores.set(mock, created);
    // A closed window stops watching; the run itself goes on, as it does on the server.
    mock.lifecycle.released.push((origin) => {
      for (const record of created.runs.values()) record.watchers.delete(origin.id);
    });
    mock.lifecycle.closed.push(() => {
      for (const record of created.runs.values()) stopTimers(record);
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
    folder = { releases: [], history: [], lock: null, ranMigrations: new Set(), env: false };
    folders.set(key, folder);
  }
  return folder;
}

export const currentRelease = (folder: FakeDeployFolder): DeployRelease | null =>
  folder.releases.find((release) => release.current) ?? null;

/** Where this machine last deployed a Project environment from. */
export const environmentKeyOf = (projectId: string, environmentKey: string): string =>
  `${projectId}\u0000${environmentKey}`;
