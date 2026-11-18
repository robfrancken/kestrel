import { createHash } from 'node:crypto';
import path from 'node:path';

import type {
  ApprovalContext,
  BranchDatabaseMode,
  BranchPlan,
  BranchPlanRequest,
  BranchPlanStep,
  PackageManager,
  RiskClass,
  SiteBranch,
} from '@suite/contracts';

import type { InstallFacts } from './commit';
import { fillArgv } from '../argv';
import type { BranchEngine } from './database';
import type { EnvChange } from './env';
import { checkoutArgs, fetchArgs, refDeleteArgs, worktreeAddArgs, worktreeRemoveArgs } from './git';
import { commandLine } from './recipe';
import type { RemoteEndpoint } from '#core/util/git-remote';
import type { EngineRun } from './snapshots';

// Local sites design §9.2: a branch run's job, what the runner does, made by the plan from the same reads as the plan
// the renderer sees. Each job step is one plan step; describeStep is how the plan shows it, and planId hashes both,
// so a run that would differ from what was reviewed has another id.

/** A branch database as the job knows it; `copyFrom` is the main SQLite file for `copy`. */
export interface JobDatabase {
  engine: BranchEngine;
  /** The engine as the site records it: the connection's (mariadb) or the family. */
  label: string;
  name: string;
  connectionId: string | null;
  /** SQLite: the file in the worktree. */
  file: string | null;
  copyFrom: string | null;
  mode: BranchDatabaseMode;
}

/**
 * One step of a job, in run order; `id` is the plan step's. Commands keep `{php}` and `{pm}` until they run. A fetch
 * writes `into` (privateRef) and refuses a commit other than `expected`, the pull request's head the user reviewed; the
 * worktree is created (or, on update, checked out) at `commit` (a local branch's), or at what the fetch brought, shown
 * as `into`. An env step that withholds writes the .env a run of untrusted code gets (untrustedEnv); an update's checkout
 * leaves the files in `keep` (its .env and SQLite file) as they are and refuses a commit whose files install or build
 * otherwise than `facts`, what its plan read, and the update installs again only where checking out changed a lockfile
 * (`reinstall`); remove deletes the fetch's ref (`removeRef`).
 */
export type JobStep =
  | {
      id: 'fetch';
      do: 'fetch';
      ref: string;
      into: string;
      expected: string | null;
      endpoint: RemoteEndpoint | null;
    }
  | { id: 'worktree'; do: 'worktree'; commit: string }
  | { id: 'checkout'; do: 'checkout'; commit: string; keep: string[]; facts: InstallFacts }
  | { id: 'env'; do: 'env'; source: string; changes: EnvChange[]; withhold: boolean }
  | {
      id: 'vendor' | 'nodeModules';
      do: 'dependencies' | 'reinstall';
      folder: string;
      lockfile: string;
      install: string[];
    }
  // `engine`: the snapshot engine's clone of the main database (`copyDatabase`) or restore of the seeded snapshot
  // (`restoreSeeded`) makes it (WP 13.19d), instead of the structure service's SQL.
  | {
      id: 'database' | 'copyDatabase' | 'restoreSeeded';
      do: 'database';
      recreate: boolean;
      engine?: EngineRun;
    }
  // After seeding: the seeded snapshot Reset to clean state restores (WP 13.19d).
  | { id: 'snapshot'; do: 'snapshot' }
  // `kept`: why the snapshots the engine can't reach stay (their connection is gone), or null.
  | { id: 'removeSnapshots'; do: 'removeSnapshots'; runs: EngineRun[]; kept: string | null }
  | { id: string; do: 'command'; argv: string[] }
  | { id: 'start'; do: 'start' }
  | { id: 'restart'; do: 'restart' }
  | { id: 'stop'; do: 'stop' }
  | { id: 'dropDatabase'; do: 'dropDatabase'; skip: string | null }
  | { id: 'removeWorktree'; do: 'removeWorktree'; force: boolean; skip: string | null }
  | { id: 'removeRef'; do: 'removeRef'; ref: string }
  | { id: 'forget'; do: 'forget' };

/** What a create run's branch site record starts as. */
export interface JobSite {
  name: string;
  slug: string;
  environmentKey: string;
  phpSetting: string;
  mainSiteId: string | null;
  /** `database` is null: the database step records it once it exists. */
  branch: Omit<SiteBranch, 'run' | 'mainSiteId'>;
  /** The branch site's vite process starts switched off: its assets are built. */
  viteOff: boolean;
}

export interface BranchJob {
  kind: BranchPlanRequest['kind'];
  projectId: string | null;
  context: ApprovalContext;
  riskClass: RiskClass;
  /** The repository's top level, where git runs. */
  repository: string;
  worktree: string;
  /** The branch site's folder in the worktree. */
  siteRoot: string;
  database: JobDatabase | null;
  /** The recipe's own commands, as main's box lists them (D8); [] when the recipe adds none. */
  recipeLines: string[];
  /**
   * create: the recipe's processes, as the branch site's own start would list them (§10.1). They are in recipeLines
   * too when the box has room, and approving it then counts for the branch site's starts; [] otherwise.
   */
  processLines: string[];
  pm: PackageManager;
  steps: JobStep[];
  /** reset, remove and update: the branch site. */
  siteId: string | null;
  /** Someone else's code (isUntrustedBranchRun): main's box asks for the recipe's commands at each commit it pins. */
  untrusted: boolean;
  /** create: what its site record starts as. */
  create: JobSite | null;
}

/** What a branch site's record says of its database, once the database step created it (review of #164). */
export const databaseRecord = (db: JobDatabase): NonNullable<SiteBranch['database']> => ({
  engine: db.label,
  name: db.name,
  connectionId: db.connectionId,
  file: db.file,
  createdBy: 'sites',
});

/** JSON with sorted keys: the canonical form a plan's id hashes (and a system change's preview, system/changes.ts). */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/**
 * The plan's id: SHA-256 of the plan and its job, canonical. The gate's token is left out: it is new every time it is
 * issued, and apply runs with one of its own.
 */
export function planId(plan: Omit<BranchPlan, 'planId'>, job: BranchJob): string {
  const database = plan.database && {
    ...plan.database,
    confirmation: plan.database.confirmation && { ...plan.database.confirmation, token: '' },
  };
  return createHash('sha256')
    .update(canonical({ plan: { ...plan, database }, job }))
    .digest('hex');
}

/** `{php}` and `{pm}` filled. */
/** A step's command as the plan shows it: Composer is found when the step runs, so it reads `composer` here. */
export const fillCommand = (argv: readonly string[], php: string, pm: string): string[] =>
  fillArgv(argv, { php, pm, composer: 'composer' });

const git = (args: string[]) => ['git', ...args];

/** How the plan shows a job step: its title, its command as it will run, whether it reaches the network. */
export function describeStep(step: JobStep, job: BranchJob, php: string): BranchPlanStep {
  const plain = (title: string): BranchPlanStep => ({ id: step.id, title, argv: null, network: false });
  switch (step.do) {
    case 'fetch':
      return {
        id: step.id,
        title: `Fetch ${step.ref} from origin`,
        argv: git(fetchArgs(step.ref, step.into)),
        network: step.endpoint !== null,
      };
    case 'worktree':
      return {
        id: step.id,
        title: `Create the worktree ${job.worktree}`,
        argv: git(worktreeAddArgs(job.worktree, step.commit)),
        network: false,
      };
    case 'env':
      return plain(
        `Write the branch’s .env from ${path.basename(step.source)}${step.withhold ? ', with its secrets left empty' : ''}`,
      );
    case 'checkout':
      return {
        id: step.id,
        title: `Check out the new commit in ${job.worktree}`,
        argv: git(checkoutArgs(step.commit)),
        network: false,
      };
    case 'dependencies':
    case 'reinstall':
      return {
        id: step.id,
        title:
          step.do === 'reinstall'
            ? `Install ${step.folder} again if ${step.lockfile} changed`
            : `Clone ${step.folder} from the main checkout when ${step.lockfile} matches, else install it`,
        argv: fillCommand(step.install, php, job.pm),
        network: true,
      };
    case 'database':
      return plain(
        step.engine?.title ?? `${step.recreate ? 'Recreate' : 'Create'} the database ${job.database!.name}`,
      );
    case 'snapshot':
      return plain(`Take a snapshot of ${job.database!.name} after seeding, for Reset to clean state`);
    case 'removeSnapshots': {
      if (step.runs.length === 0) return plain(step.kept ?? 'No snapshots to remove');
      const title =
        step.runs.length === 1 ? step.runs[0]!.title : `Remove the site’s ${step.runs.length} snapshots`;
      return plain(step.kept === null ? title : `${title}; ${step.kept}`);
    }
    case 'command':
      return {
        id: step.id,
        title: commandLine(step.argv),
        argv: fillCommand(step.argv, php, job.pm),
        network: false,
      };
    case 'start':
      return plain('Start the branch site');
    case 'restart':
      return plain('Restart the branch site');
    case 'stop':
      return plain('Stop the branch site');
    case 'dropDatabase':
      return plain(step.skip ?? `Drop the database ${job.database!.name}`);
    case 'removeWorktree':
      return step.skip !== null
        ? plain(step.skip)
        : {
            id: step.id,
            title: `Remove the worktree ${job.worktree}`,
            argv: git(worktreeRemoveArgs(job.worktree, step.force)),
            network: false,
          };
    case 'removeRef':
      return {
        id: step.id,
        title: `Delete the fetched ref ${step.ref}`,
        argv: git(refDeleteArgs(step.ref)),
        network: false,
      };
    case 'forget':
      return plain('Forget the branch site and its logs');
  }
}
