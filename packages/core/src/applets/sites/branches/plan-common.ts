import path from 'node:path';

import type {
  ApprovalContext,
  BranchPlan,
  BranchWarning,
  ConfirmationRequired,
  ProjectEnvironment,
  ProjectFile,
  RiskClass,
  Rung,
  Snapshot,
  SnapshotAction,
  SnapshotPlan,
} from '@suite/contracts';

import type { AppStore, ProjectRecord, SiteRecord } from '#core/store/types';
import type { SiteFacts } from '../detect';
import type { GitQueries } from './git';
import { describeStep, planId, type BranchJob, type JobDatabase, type JobStep } from './job';
import type { BranchRecipe } from './recipe';

// Local sites design §9.2: what the create, reset, remove and update plans share: their reads, the steps after the
// database, and how a job becomes the plan the renderer sees, with its id.

export interface BuiltPlan {
  plan: BranchPlan;
  job: BranchJob;
}

/** What a plan reads. Nothing here writes, fetches or connects. */
export interface PlanDeps {
  store: Pick<AppStore, 'projects' | 'sites' | 'projectLinks' | 'connections'>;
  environments(projectId: string): Promise<readonly ProjectEnvironment[]>;
  /** The Project's file, else its last good copy. */
  projectFile(projectId: string): Promise<ProjectFile | null>;
  git: GitQueries;
  exists(file: string): Promise<boolean>;
  realpath(file: string): Promise<string>;
  readText(file: string): Promise<string | null>;
  detect(root: string): Promise<SiteFacts>;
  /** The PHP binary a site of this record runs, for the plan's argv. */
  php(record: SiteRecord): Promise<string>;
  /** The gate's answer for these statements on the connection (origin structure), or null when it allows them. */
  confirmation(connectionId: string, statements: string[]): ConfirmationRequired | null;
  rung(context: ApprovalContext, riskClass: RiskClass): Promise<Rung>;
  /** The router (WP 13.9b): whether it listens, and `sites.routerPort`, which branch URLs name. */
  router(): { listening: boolean; port: number };
  /** `sites.worktreesFolder`: '' puts worktrees beside the repository (D5). */
  worktreesFolder(): string;
  isFolder(file: string): Promise<boolean>;
  /** Whether `file` itself is a regular file: a link there is not, whatever it leads to. */
  isFile(file: string): Promise<boolean>;
  /** The snapshot engine (WP 13.19d): reads only, as plans do. */
  snapshots: {
    /** What `action` would do now, built with `newId`: its steps and the gate's answer. */
    plan(action: SnapshotAction, newId: string): Promise<Omit<SnapshotPlan, 'planId'>>;
    /** A site's snapshots. */
    list(siteId: string): Snapshot[];
    /** The digest a seeded snapshot was taken with (seeded.ts), or null. */
    seededWith(snapshotId: string): Promise<string | null>;
    /** `snapshots.autoKeep`: how many automatic snapshots of a database are kept. */
    autoKeep(): number;
  };
  /** The digest of what a site's seeded snapshot is seeded from, now (seeded.ts), or null when it can't be read. */
  seededDigest(siteRoot: string): Promise<string | null>;
}

/**
 * A Project's main site (its first site that isn't a branch's), the folder its branches come from (the main site's,
 * else the Project's, symlinks resolved), and the git repository that folder is in, or null.
 */
export async function mainCheckout(
  project: Pick<ProjectRecord, 'id' | 'rootPath'>,
  deps: Pick<PlanDeps, 'store' | 'git' | 'realpath'>,
): Promise<{ main: SiteRecord | null; mainRoot: string; repository: string | null }> {
  const main =
    deps.store.sites.list().find((record) => record.projectId === project.id && record.branch === null) ??
    null;
  const mainRoot = await deps.realpath(main?.rootPath ?? project.rootPath);
  return { main, mainRoot, repository: await deps.git.topLevel(mainRoot) };
}

const MIGRATE = ['{php}', 'artisan', 'migrate', '--force'];
const SEED = ['{php}', 'artisan', 'db:seed', '--force'];
export const SEEDER = path.join('database', 'seeders', 'DatabaseSeeder.php');

/**
 * The steps a create and a reset share after the database: migrate, seed, the seeded snapshot (a server database only:
 * the engine reaches it through its connection), the setup and build commands.
 */
export function afterDatabase(
  laravel: boolean,
  db: JobDatabase | null,
  seeder: boolean,
  commands: { setup: string[][]; build: string[][] },
): JobStep[] {
  const migrates = laravel && db !== null && db.mode !== 'empty';
  const seeds = migrates && db.mode === 'seed' && seeder;
  return [
    ...(migrates ? [{ id: 'migrate', do: 'command' as const, argv: MIGRATE }] : []),
    ...(seeds ? [{ id: 'seed', do: 'command' as const, argv: SEED }] : []),
    ...(seeds && db.engine !== 'sqlite' && db.connectionId !== null
      ? [{ id: 'snapshot' as const, do: 'snapshot' as const }]
      : []),
    ...commands.setup.map((argv, i) => ({ id: `setup.${i + 1}`, do: 'command' as const, argv })),
    ...commands.build.map((argv, i) => ({ id: `build.${i + 1}`, do: 'command' as const, argv })),
  ];
}

/** The build commands a branch runs: the recipe's, else a Vite project's build, so it runs without a dev server. */
export const buildCommands = (recipe: Pick<BranchRecipe, 'build'>, vite: boolean): string[][] =>
  recipe.build.length > 0 ? recipe.build : vite ? [['{pm}', 'run', 'build']] : [];

export interface PlanView {
  site: BranchPlan['site'];
  head: BranchPlan['head'];
  pullRequest: BranchPlan['pullRequest'];
  env: BranchPlan['env'];
  /** The SQL the database steps run through the structure service, in order. */
  statements: string[];
  /** What the snapshot engine's steps run (WP 13.19d), shown after them, and the gate's answer for them. */
  engine?: { lines: string[]; confirmation: ConfirmationRequired | null };
  warnings: BranchWarning[];
  /** What apply's `typed` must be, besides what the gate asks for. */
  typed: string | null;
  /** The PHP binary the plan's commands show. */
  php: string;
}

/** The plan for `job`: its steps described, the gate's answer for its SQL, the rung it asks, and its id. */
export async function finish(job: BranchJob, view: PlanView, deps: PlanDeps): Promise<BuiltPlan> {
  const { statements, engine, php, typed, ...shown } = view;
  const db = job.database;
  const confirmation =
    (db === null || db.connectionId === null || statements.length === 0
      ? null
      : deps.confirmation(db.connectionId, statements)) ??
    engine?.confirmation ??
    null;
  const plan: Omit<BranchPlan, 'planId'> = {
    kind: job.kind,
    site: shown.site,
    head: shown.head,
    pullRequest: shown.pullRequest,
    steps: job.steps.map((step) => describeStep(step, job, php)),
    env: shown.env,
    database: db && {
      engine: db.label,
      name: db.name,
      connectionId: db.connectionId,
      statements: [...statements, ...(engine?.lines ?? [])],
      confirmation,
    },
    approval: {
      riskClass: job.riskClass,
      rung: await deps.rung(job.context, job.riskClass),
      typedText: typed ?? (confirmation?.requireTypedName ? confirmation.connectionName : null),
    },
    warnings: shown.warnings,
  };
  return { plan: { planId: planId(plan, job), ...plan }, job };
}
