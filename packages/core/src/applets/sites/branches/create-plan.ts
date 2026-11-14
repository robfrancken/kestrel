import path from 'node:path';

import {
  isUntrustedBranchRun,
  suiteError,
  type BranchDatabaseMode,
  type BranchPlanRequest,
  type BranchWarning,
  type PackageManager,
} from '@suite/contracts';

import { draftRecord, environmentFor, slugOf } from '../records';
import { createStatement, engineOf, sameServer, servesEngine } from './database';
import { envRows, envValues, withheldKeys, type EnvChange } from './env';
import { privateRef } from './git';
import type { BranchJob, JobDatabase, JobStep } from './job';
import { branchDatabaseName, branchUrl, isInside, siteRootIn, worktreePath } from './names';
import {
  afterDatabase,
  buildCommands,
  finish,
  mainCheckout,
  SEEDER,
  type BuiltPlan,
  type PlanDeps,
} from './plan-common';
import { recipeProcessLines } from '../recipe/approval';
import { COMPOSER_INSTALL, FROZEN_INSTALL } from '../tasks';
import { readSitesSection } from '../recipe/section';
import { branchRecipe, commandLine } from './recipe';
import { remoteEndpoint, type RemoteEndpoint } from '#core/util/git-remote';
import { cloneAction, planEngine, type PlanIds } from './snapshots';

// Local sites design §9.1: the plan to run a branch. The worktree goes beside the repository, detached at the commit
// the plan names (a local branch's now, else what the fetch brings), with its own .env and database; then its
// dependencies, migrate and seed (D6), the recipe's setup and build commands, and the start. A pull request's run is
// pinned to the head the user reviewed, and a run of someone else's code (isUntrustedBranchRun) gets the main
// checkout's secrets empty: that code still runs with the user's own access to this computer.

/** The main checkout's .env, else its .env.example: the file a branch's .env starts from. */
export async function envSource(
  root: string,
  deps: PlanDeps,
): Promise<{ file: string; text: string } | null> {
  for (const name of ['.env', '.env.example']) {
    const file = path.join(root, name);
    const text = await deps.readText(file);
    if (text !== null) return { file, text };
  }
  return null;
}

interface Where {
  projectId: string;
  environmentKey: string;
  slug: string;
  mainRoot: string;
  siteRoot: string;
}

/** The database a branch gets, from the main .env's DB_CONNECTION; null without one. */
function branchDatabase(
  driver: string | undefined,
  mainDatabase: string | undefined,
  where: Where,
  mode: BranchDatabaseMode,
  deps: PlanDeps,
): JobDatabase | null {
  if (driver === undefined || driver === '') return null;
  const engine = engineOf(driver);
  if (engine === null)
    throw suiteError(
      'INVALID_INPUT',
      `Run branch gives a branch its own SQLite, MySQL, MariaDB or Postgres database; DB_CONNECTION is ${driver}`,
    );
  if (engine === 'sqlite') {
    let copyFrom: string | null = null;
    if (mode === 'copy') {
      copyFrom =
        mainDatabase !== undefined && path.isAbsolute(mainDatabase)
          ? mainDatabase
          : path.join(where.mainRoot, 'database', 'database.sqlite');
      if (!isInside(copyFrom, where.mainRoot))
        throw suiteError('INVALID_INPUT', 'Only a SQLite file inside the main checkout can be copied');
    }
    const file = path.join(where.siteRoot, 'database', 'database.sqlite');
    return { engine, label: 'sqlite', name: path.basename(file), connectionId: null, file, copyFrom, mode };
  }
  // A server's copy is the snapshot engine's clone of the main database (WP 13.19d): it needs the name to copy.
  if (mode === 'copy' && !mainDatabase)
    throw suiteError('INVALID_INPUT', 'The main checkout’s .env names no DB_DATABASE to copy');
  // D12: only through a `database` connection linked to the environment, whose secrets stay in the core.
  const connection = deps.store.projectLinks
    .forProject(where.projectId, where.environmentKey)
    .filter((link) => link.applet === 'database' && link.kind === 'connection')
    .map((link) => deps.store.connections.get(link.targetId))
    .find((config) => config !== null && servesEngine(engine, config.engine));
  return {
    engine,
    label: connection?.engine ?? engine,
    name: branchDatabaseName(mainDatabase ?? '', where.slug),
    connectionId: connection?.id ?? null,
    file: null,
    copyFrom: null,
    mode,
  };
}

type DependencyStep = Extract<JobStep, { folder: string }>;

/** Clone-or-install steps for what a folder installs from (D9): composer.json, and the package manager's lockfile. */
export function installSteps(
  { composer, jsLock }: { composer: boolean; jsLock: boolean },
  pm: PackageManager | null,
): DependencyStep[] {
  return [
    ...(composer
      ? [
          {
            id: 'vendor' as const,
            do: 'dependencies' as const,
            folder: 'vendor',
            lockfile: 'composer.lock',
            install: COMPOSER_INSTALL,
          },
        ]
      : []),
    ...(jsLock && pm !== null
      ? [
          {
            id: 'nodeModules' as const,
            do: 'dependencies' as const,
            folder: 'node_modules',
            lockfile: FROZEN_INSTALL[pm].lockfile,
            install: ['{pm}', ...FROZEN_INSTALL[pm].argv],
          },
        ]
      : []),
  ];
}

/** installSteps for the main checkout's folder, which a create's worktree starts as. */
async function dependencySteps(
  root: string,
  pm: PackageManager | null,
  deps: PlanDeps,
): Promise<DependencyStep[]> {
  const [composer, jsLock] = await Promise.all([
    deps.exists(path.join(root, 'composer.json')),
    pm === null ? false : deps.exists(path.join(root, FROZEN_INSTALL[pm].lockfile)),
  ]);
  return installSteps({ composer, jsLock }, pm);
}

/** The .env keys a branch run writes itself: its router URL, its database, no session domain, the recipe's own. */
export const branchEnvChanges = (
  url: string,
  db: JobDatabase | null,
  recipeEnv: Readonly<Record<string, string>>,
): EnvChange[] => [
  { key: 'APP_URL', value: url },
  ...(db ? [{ key: 'DB_DATABASE', value: db.file ?? db.name }] : []),
  { key: 'SESSION_DOMAIN', value: null },
  ...Object.entries(recipeEnv).map(([key, value]) => ({ key, value })),
];

/**
 * `sites.worktreesFolder`, checked when the plan is made (sites Phase 2 plan, builder's choice 13): '' when unset, else
 * the folder's real path. It must be absolute, an existing folder, and outside the Project folder and the repository,
 * whose own files the worktree would otherwise sit among.
 */
async function worktreesFolder(deps: PlanDeps, projectRoot: string, repository: string): Promise<string> {
  const setting = deps.worktreesFolder();
  if (setting === '') return '';
  const refuse = (why: string) =>
    suiteError('INVALID_INPUT', `The worktrees folder ${setting} ${why}`, {
      hint: 'Choose another folder for branch worktrees in Settings, or clear it to put them beside the repository.',
    });
  if (!path.isAbsolute(setting)) throw refuse('isn’t an absolute path');
  if (!(await deps.isFolder(setting))) throw refuse('isn’t an existing folder');
  const folder = await deps.realpath(setting);
  for (const root of [await deps.realpath(projectRoot), repository])
    if (isInside(folder, root)) throw refuse(`is inside ${root}`);
  return folder;
}

export async function createPlan(
  request: Extract<BranchPlanRequest, { kind: 'create' }>,
  deps: PlanDeps,
  ids: PlanIds,
): Promise<BuiltPlan> {
  const { projectId, branch } = request;
  const project = deps.store.projects.get(projectId);
  if (!project) throw suiteError('NOT_FOUND', `Project ${projectId} not found`);
  const records = deps.store.sites.list();
  if (records.some((record) => record.projectId === projectId && record.branch?.name === branch))
    throw suiteError(
      'INVALID_INPUT',
      `${branch} already runs as a branch site: reset its database or remove it`,
    );
  const { main, mainRoot, repository } = await mainCheckout(project, deps);
  const environmentKey = environmentFor(
    await deps.environments(projectId),
    request.environmentKey ?? main?.environmentKey ?? undefined,
  );
  if (repository === null) throw suiteError('INVALID_INPUT', `${mainRoot} is not in a git repository`);
  const slug = slugOf(branch);
  const worktree = worktreePath(repository, slug, await worktreesFolder(deps, project.rootPath, repository));
  // {brand} never writes into a folder it didn't create.
  if (await deps.exists(worktree))
    throw suiteError('INVALID_INPUT', `${worktree} exists already`, {
      hint: 'Move or remove that folder, then plan the run again.',
    });
  const siteRoot = siteRootIn(worktree, repository, mainRoot);

  // A local branch runs at its commit now; anything else is fetched first.
  const local =
    request.remoteRef === undefined ? await deps.git.commit(repository, `refs/heads/${branch}`) : null;
  const fetchRef = request.remoteRef ?? (local === null ? `refs/heads/${branch}` : null);
  let endpoint: RemoteEndpoint | null = null;
  if (fetchRef !== null) {
    const url = await deps.git.originUrl(repository);
    if (url === null)
      throw suiteError(
        'NOT_FOUND',
        `${branch} isn’t a local branch, and ${project.data.name} has no remote named origin`,
      );
    endpoint = remoteEndpoint(url);
  }

  const [facts, file, checkedOut, source, seeder] = await Promise.all([
    deps.detect(mainRoot),
    deps.projectFile(projectId),
    deps.git.worktrees(repository),
    envSource(mainRoot, deps),
    deps.exists(path.join(mainRoot, SEEDER)),
  ]);
  const recipe = branchRecipe(file);
  const untrusted = isUntrustedBranchRun(request);
  const mode = request.database ?? recipe.database ?? 'seed';
  if (untrusted && mode === 'copy')
    throw suiteError(
      'INVALID_INPUT',
      'Copying would hand the main database to the pull request’s code: choose seed, migrate or empty',
    );
  const values = source
    ? envValues(source.text, [
        'DB_CONNECTION',
        'DB_DATABASE',
        'DB_HOST',
        'DB_PORT',
        'APP_URL',
        'SESSION_DOMAIN',
      ])
    : {};
  const where = { projectId, environmentKey, slug, mainRoot, siteRoot };
  const db = branchDatabase(values.DB_CONNECTION, values.DB_DATABASE, where, mode, deps);
  const clone =
    db !== null && db.engine !== 'sqlite' && db.mode === 'copy' && db.connectionId !== null
      ? await planEngine(
          deps,
          ids,
          'database',
          cloneAction(db.connectionId, values.DB_DATABASE!, db.name),
          `Copy the main database ${values.DB_DATABASE!} into ${db.name}`,
        )
      : null;
  // A copy never replaces a database that exists already, as CREATE DATABASE never did (review of #392, B2).
  if (clone?.replaced === true)
    throw suiteError(
      'INVALID_INPUT',
      `${db!.name} exists already: remove it first, or choose another database`,
      {
        data: { reason: 'targetExists' },
      },
    );
  const mainSlug = main?.slug ?? slugOf(project.data.name);
  const router = deps.router();
  const url = branchUrl(slug, mainSlug, router.port);
  const changes = branchEnvChanges(url, db, recipe.env);
  const withheld = source && untrusted ? withheldKeys(source.text, changes) : [];
  const build = buildCommands(recipe, facts.vite);
  const into = privateRef(slug);
  // The pull request's head pins a fetched run only: a local branch runs at its own commit, which the plan shows.
  const reviewed = request.pullRequest?.headSha ?? null;
  const steps: JobStep[] = [
    ...(fetchRef === null
      ? []
      : [{ id: 'fetch' as const, do: 'fetch' as const, ref: fetchRef, into, expected: reviewed, endpoint }]),
    { id: 'worktree', do: 'worktree', commit: local ?? into },
    ...(source
      ? [{ id: 'env' as const, do: 'env' as const, source: source.file, changes, withhold: untrusted }]
      : []),
    ...(await dependencySteps(mainRoot, facts.packageManager, deps)),
    ...(db
      ? [
          {
            id: clone === null ? ('database' as const) : ('copyDatabase' as const),
            do: 'database' as const,
            recreate: false,
            ...(clone === null ? {} : { engine: clone.run }),
          },
        ]
      : []),
    ...afterDatabase(facts.laravel, db, seeder, { setup: recipe.setup, build }),
    { id: 'start', do: 'start' },
  ];

  const warnings: BranchWarning[] = [];
  if (checkedOut.some((entry) => entry.branch === `refs/heads/${branch}`)) warnings.push('branchCheckedOut');
  if (db !== null && db.engine !== 'sqlite' && db.connectionId === null) warnings.push('noConnection');
  if (facts.laravel && db !== null && mode === 'seed' && !seeder) warnings.push('noSeeder');
  if (!router.listening) warnings.push('noRouter');
  // Any run of code that may be someone else's says so, a pull request typed as #7 or opened from a link included.
  if (untrusted) warnings.push('fork');
  if (withheld.length > 0) warnings.push('secretsWithheld');
  const connection = db?.connectionId ? deps.store.connections.get(db.connectionId) : null;
  if (db !== null && db.engine !== 'sqlite' && connection && !sameServer(db.engine, connection, values))
    warnings.push('dbHostMismatch');

  const ref = request.remoteRef ?? `refs/heads/${branch}`;
  const job: BranchJob = {
    kind: 'create',
    projectId,
    context: { projectId, environmentKey },
    riskClass: 'execute',
    repository,
    worktree,
    siteRoot,
    database: db,
    ...recipeBox(
      [...recipe.setup, ...recipe.build].map(commandLine),
      recipeProcessLines(readSitesSection(file).section),
    ),
    pm: facts.packageManager ?? 'npm',
    steps,
    siteId: null,
    untrusted,
    create: {
      name: branch,
      slug: `${slug}-${mainSlug}`,
      environmentKey,
      phpSetting: main?.phpSetting ?? '',
      mainSiteId: main?.id ?? null,
      branch: {
        name: branch,
        slug,
        ref,
        // Until the fetch says which commit it brought: git's null id.
        head: { sha: local ?? '0'.repeat(40), subject: '', fetchedAt: null },
        worktreePath: worktree,
        // Recorded by the database step once it exists: a run that fails before has nothing to drop, and a name that
        // was taken already (CREATE fails) is never recorded as {brand}'s.
        database: null,
      },
      viteOff: build.length > 0 && facts.vite,
    },
  };
  return finish(
    job,
    {
      site: { name: branch, slug, url, worktreePath: worktree },
      head: { ref, sha: local ?? reviewed },
      pullRequest: request.pullRequest ?? null,
      env: envRows(values, changes, withheld),
      statements: db && db.engine !== 'sqlite' && clone === null ? [createStatement(db.engine, db.name)] : [],
      ...(clone === null ? {} : { engine: { lines: clone.lines, confirmation: clone.confirmation } }),
      warnings,
      typed: null,
      php: await deps.php(main ?? { ...draftRecord(mainRoot), projectId }),
    },
    deps,
  );
}

/** Main's box shows at most this many lines (main.confirmProgram's `args`). */
const BOX_LINES = 40;

/**
 * The box's lines: the setup and build commands, then the recipe's processes when they fit, so one approval covers
 * the branch site's start too (plan §2 choice 4). When they don't, the run starts the detected processes only, and
 * the branch site's first start asks for the rest itself.
 */
export function recipeBox(
  commands: string[],
  processes: string[],
): Pick<BranchJob, 'recipeLines' | 'processLines'> {
  if (commands.length + processes.length > BOX_LINES) return { recipeLines: commands, processLines: [] };
  return { recipeLines: [...commands, ...processes], processLines: processes };
}
