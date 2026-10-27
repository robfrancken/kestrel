import path from 'node:path';

import { brand } from '@suite/brand';

import {
  isSuiteError,
  suiteError,
  type BranchDatabaseMode,
  type BranchPlanRequest,
  type BranchWarning,
  type SiteBranch,
} from '@suite/contracts';

import type { SiteRecord } from '#core/store/types';
import { approvalContext } from '../records';
import { sitesError } from '../view';
import { createStatement, dropStatement, engineOf } from './database';
import { envValues } from './env';
import { privateRef } from './git';
import type { BranchJob, JobDatabase } from './job';
import { branchUrl, mainSlugOf, repositoryOf } from './names';
import { afterDatabase, finish, SEEDER, type BuiltPlan, type PlanDeps } from './plan-common';
import { branchRecipe, commandLine } from './recipe';
import { cloneAction, combined, planEngine, type PlanIds, type PlannedEngine } from './snapshots';

// Local sites design §9.2 and SITES-9: the plans for a branch site that runs already. Reset drops and recreates its
// database, then migrates, seeds and runs the recipe's setup again (destructive); through the snapshot engine (WP
// 13.19d) it restores the newest seeded snapshot instead while the migrations are the ones it was seeded with (Q15),
// and a branch whose recipe copies the main database copies it again. Remove stops it, drops the database only when
// {brand} created it and it isn't the main one, removes the site's snapshots, removes the worktree only when git lists
// it as one (with --force only after the typed text a dirty worktree asks for), deletes the ref its fetch wrote, and
// forgets the record. The git branch stays.

export type BranchSite = SiteRecord & { branch: SiteBranch };

export function branchSiteOf(store: PlanDeps['store'], siteId: string): BranchSite {
  const record = store.sites.get(siteId);
  if (!record) throw suiteError('NOT_FOUND', `Site ${siteId} not found`);
  if (record.branch === null) throw suiteError('INVALID_INPUT', `${record.name} isn’t a branch site`);
  return record as BranchSite;
}

/** The job's database from the site's record; the mode is the recipe's (default seed). */
export function recordedDatabase(
  record: BranchSite,
  mode: BranchDatabaseMode,
  mainRoot: string,
): JobDatabase | null {
  const db = record.branch.database;
  const engine = db === null ? null : engineOf(db.engine);
  if (db === null || engine === null) return null;
  return {
    engine,
    label: db.engine,
    name: db.name,
    connectionId: db.connectionId,
    file: db.file,
    copyFrom:
      engine === 'sqlite' && mode === 'copy' ? path.join(mainRoot, 'database', 'database.sqlite') : null,
    mode,
  };
}

/**
 * Reset to clean state (Q15): a restore of the site's newest seeded snapshot of its database, while the migrations are
 * the ones it was seeded with; null when there is none to restore, and the reset migrates and seeds again.
 */
async function seededRestore(
  record: BranchSite,
  db: JobDatabase,
  deps: PlanDeps,
  ids: PlanIds,
): Promise<PlannedEngine | null> {
  const { connectionId } = db;
  if (connectionId === null) return null;
  const [newest] = deps.snapshots
    .list(record.id)
    .filter(
      (snapshot) =>
        snapshot.origin === 'seeded' &&
        snapshot.connectionId === connectionId &&
        snapshot.database === db.name &&
        snapshot.bytes !== null,
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  if (newest === undefined) return null;
  const [then, now] = await Promise.all([
    deps.snapshots.seededWith(newest.id),
    deps.migrations(record.rootPath),
  ]);
  if (then === null || now === null || then !== now) return null;
  return planEngine(
    deps,
    ids,
    'database',
    { action: 'restore', snapshotId: newest.id, into: { connectionId, database: db.name } },
    `Restore the seeded snapshot of ${db.name} from ${newest.createdAt}: its migrations haven’t changed since`,
  ).catch((error: unknown) => {
    // Its file or its copy on the server is gone: migrate and seed again.
    if (isSuiteError(error) && error.code === 'NOT_FOUND') return null;
    throw error;
  });
}

/** Why the remove plan keeps the database, or null when it drops it. */
function keepsDatabase(
  db: JobDatabase | null,
  mainDatabase: string | undefined,
  deps: PlanDeps,
): string | null {
  if (db === null) return 'No database of its own to drop';
  if (db.engine === 'sqlite') return `${db.name} goes with the worktree`;
  if (db.name === mainDatabase) return `${db.name} is the main checkout’s database: it is kept`;
  if (db.connectionId === null || deps.store.connections.get(db.connectionId) === null)
    return `The connection that created ${db.name} is gone: it is kept`;
  return null;
}

/**
 * The repository a branch site's worktree belongs to: its main site's (a worktree under `sites.worktreesFolder` says
 * nothing about where the repository is), else the one its `<folder>.worktrees` folder is named after (D5).
 */
export async function repositoryFor(record: BranchSite, deps: PlanDeps): Promise<string> {
  const mainId = record.branch.mainSiteId;
  const main = mainId === record.id ? null : deps.store.sites.get(mainId);
  const topLevel = main ? await deps.git.topLevel(await deps.realpath(main.rootPath)) : null;
  return topLevel ?? repositoryOf(record.branch.worktreePath);
}

export async function sitePlan(
  request: Extract<BranchPlanRequest, { kind: 'resetDatabase' | 'remove' }>,
  deps: PlanDeps,
  ids: PlanIds,
): Promise<BuiltPlan> {
  const record = branchSiteOf(deps.store, request.siteId);
  const { branch } = record;
  const worktree = branch.worktreePath;
  const repository = await repositoryFor(record, deps);
  const mainRoot = path.join(repository, path.relative(worktree, record.rootPath));
  const recipe = branchRecipe(record.projectId === null ? null : await deps.projectFile(record.projectId));
  const db = recordedDatabase(record, recipe.database ?? 'seed', mainRoot);
  const mainSlug = mainSlugOf(record, deps.store);
  const view = {
    site: {
      name: record.name,
      slug: branch.slug,
      url: branchUrl(branch.slug, mainSlug, deps.router().port),
      worktreePath: worktree,
    },
    head: { ref: branch.ref, sha: branch.head.sha },
    pullRequest: null,
    env: [],
    php: await deps.php(record),
  };
  const base = {
    projectId: record.projectId,
    context: approvalContext(record),
    riskClass: 'destructive' as const,
    repository,
    worktree,
    siteRoot: record.rootPath,
    database: db,
    siteId: record.id,
    untrusted: false,
    create: null,
  };

  // Phase 3 (plan §3.6): a worktree made outside {brand} and adopted. Its worktree and database aren't {brand}'s, so
  // remove only forgets the site, and its database is never reset.
  const adopted = branch.worktreeOwner === 'user';
  const mainText = await deps.readText(path.join(mainRoot, '.env'));
  const mainDatabase = mainText === null ? undefined : envValues(mainText, ['DB_DATABASE']).DB_DATABASE;

  if (request.kind === 'resetDatabase') {
    if (adopted)
      throw sitesError(
        'INVALID_INPUT',
        `${record.name} is a worktree made outside ${brand.name}: its database isn’t one to reset`,
        'notCreatedHere',
      );
    if (db === null) throw suiteError('INVALID_INPUT', `${record.name} has no database of its own to reset`);
    if (
      db.engine !== 'sqlite' &&
      (db.connectionId === null || deps.store.connections.get(db.connectionId) === null)
    )
      throw suiteError('INVALID_INPUT', `The connection that created ${db.name} is gone`);
    // Branch databases only: a reset never drops, restores into or copies onto the main checkout's.
    if (db.engine !== 'sqlite' && db.name === mainDatabase)
      throw suiteError('INVALID_INPUT', `${db.name} is the main checkout’s database: it isn’t reset`);
    if (db.engine !== 'sqlite' && db.mode === 'copy' && !mainDatabase)
      throw suiteError('INVALID_INPUT', 'The main checkout’s .env names no DB_DATABASE to copy');
    const [facts, seeder] = await Promise.all([
      deps.detect(record.rootPath),
      deps.exists(path.join(record.rootPath, SEEDER)),
    ]);
    const restore =
      db.engine !== 'sqlite' && db.mode === 'seed' ? await seededRestore(record, db, deps, ids) : null;
    const engine =
      restore ??
      (db.engine !== 'sqlite' && db.mode === 'copy' && db.connectionId !== null
        ? await planEngine(
            deps,
            ids,
            'database',
            cloneAction(db.connectionId, mainDatabase!, db.name),
            `Copy the main database ${mainDatabase!} over ${db.name}`,
          )
        : null);
    const commands = { setup: recipe.setup, build: [] };
    const job: BranchJob = {
      ...base,
      kind: 'resetDatabase',
      pm: facts.packageManager ?? 'npm',
      recipeLines: recipe.setup.map(commandLine),
      processLines: [],
      steps: [
        { id: 'stop', do: 'stop' },
        {
          id: restore !== null ? 'restoreSeeded' : engine !== null ? 'copyDatabase' : 'database',
          do: 'database',
          recreate: true,
          ...(engine === null ? {} : { engine: engine.run }),
        },
        // The restored snapshot is migrated and seeded already: only the recipe's setup runs again.
        ...(restore === null
          ? afterDatabase(facts.laravel, db, seeder, commands)
          : afterDatabase(false, null, false, commands)),
        { id: 'start', do: 'start' },
      ],
    };
    const warnings: BranchWarning[] =
      facts.laravel && db.mode === 'seed' && !seeder && restore === null ? ['noSeeder'] : [];
    const statements =
      db.engine === 'sqlite' || engine !== null
        ? []
        : [dropStatement(db.engine, db.name), createStatement(db.engine, db.name)];
    return finish(
      job,
      {
        ...view,
        statements,
        ...(engine === null ? {} : { engine: combined([engine]) }),
        warnings,
        typed: null,
      },
      deps,
    );
  }

  const present = await deps.exists(worktree);
  const dirty = !adopted && present && (await deps.git.dirty(worktree));
  const real = present ? await deps.realpath(worktree) : worktree;
  const registered = present && (await deps.git.worktrees(repository)).some((entry) => entry.path === real);
  const fetched = privateRef(branch.slug);
  const hasRef = !adopted && (await deps.git.commit(repository, fetched)) !== null;
  const kept = keepsDatabase(db, mainDatabase, deps);
  // §11: a branch site's snapshots go with it, each removed as the engine plans it.
  const removals = await Promise.all(
    deps.snapshots
      .list(record.id)
      .map((snapshot) =>
        planEngine(
          deps,
          ids,
          `remove:${snapshot.id}`,
          { action: 'remove', snapshotId: snapshot.id },
          `Remove the snapshot of ${snapshot.database} from ${snapshot.createdAt}`,
        ),
      ),
  );
  const job: BranchJob = {
    ...base,
    kind: 'remove',
    pm: 'npm',
    recipeLines: [],
    processLines: [],
    steps: [
      { id: 'stop', do: 'stop' },
      {
        id: 'dropDatabase',
        do: 'dropDatabase',
        skip: adopted ? `Its database wasn’t made by ${brand.name}: it stays` : kept,
      },
      ...(removals.length === 0
        ? []
        : [
            {
              id: 'removeSnapshots' as const,
              do: 'removeSnapshots' as const,
              runs: removals.map((r) => r.run),
            },
          ]),
      {
        id: 'removeWorktree',
        do: 'removeWorktree',
        force: dirty,
        skip: adopted
          ? `${worktree} was made outside ${brand.name}: it stays`
          : !present
            ? `${worktree} is gone already`
            : registered
              ? null
              : `${worktree} isn’t a worktree of ${repository}`,
      },
      ...(hasRef ? [{ id: 'removeRef' as const, do: 'removeRef' as const, ref: fetched }] : []),
      { id: 'forget', do: 'forget' },
    ],
  };
  const statements =
    !adopted && kept === null && db !== null && db.engine !== 'sqlite'
      ? [dropStatement(db.engine, db.name)]
      : [];
  return finish(
    job,
    {
      ...view,
      statements,
      ...(removals.length === 0 ? {} : { engine: combined(removals) }),
      warnings: dirty ? ['dirtyWorktree'] : [],
      // git worktree remove --force throws away the changes: the branch's name is typed first.
      typed: dirty ? record.name : null,
    },
    deps,
  );
}
