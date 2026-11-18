import {
  DEPLOY_MIGRATIONS_ERROR_MAX_BYTES,
  stricterRung,
  type DeployMigrations,
  type DeployPlan,
  type DeployPlanServer,
  type DeployPlanStep,
} from '@suite/contracts';

import { registerPreview } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import {
  CANNED_MIGRATIONS,
  commitOn,
  DEPLOY_USER,
  driverFor,
  fakeSha,
  previewMigrations,
  branchCommits,
} from './canned';
import {
  approvalSummary,
  commitsSince,
  finishPlan,
  recipeChanged,
  serverReaches,
  type PlanInput,
} from './plan';
import { clampBytes } from './refusals';
import { folderOf, labelOf, legFolders, recipeText } from './stage';
import {
  currentRelease,
  deployStore,
  environmentKeyOf,
  type FakeDeployFolder,
  type RunRecord,
} from './store';
import { rungInfo } from './target';

// A run's plan in the mock (deploy applet design §3.5–§3.6): the migrations preview, the plan's facts from the fake
// server folder, and its registration as the approval's preview. plan.ts holds the pure parts.

const unpreviewed = (status: DeployMigrations['status']): DeployMigrations => ({
  status,
  driver: null,
  pending: [],
  tableMissing: false,
  error: null,
});

/** What `mock/fail-preview`'s pretend step reports: the database the release's .env names isn't reachable. */
const PREVIEW_ERROR =
  'SQLSTATE[HY000] [2002] Connection refused (Connection: mysql, SQL: select * from migrations)';

/** The pending migrations' preview (§3.5); remembers which ones `migrate` will run. */
function migrationsFor(mock: MockState, record: RunRecord, folder: FakeDeployFolder): DeployMigrations {
  const { recipe, run } = record;
  record.pending = [];
  if (recipe.strategy === 'script') return unpreviewed('notPreviewed');
  if (recipe.migrate === null) return unpreviewed('none');
  record.pending = CANNED_MIGRATIONS.map((m) => m.name).filter((name) => !folder.ranMigrations.has(name));
  if (recipe.migrate.preview === 'none') return unpreviewed('notPreviewed');
  const driver = driverFor(mock, run.projectId, run.environmentKey);
  if (record.previewFails)
    return {
      ...unpreviewed('failed'),
      driver,
      error: clampBytes(PREVIEW_ERROR, DEPLOY_MIGRATIONS_ERROR_MAX_BYTES),
    };
  if (record.pending.length === 0) return { ...unpreviewed('none'), driver };
  return {
    status: 'pending',
    driver,
    pending: previewMigrations(record.pending, driver),
    tableMissing: folder.ranMigrations.size === 0,
    error: null,
  };
}

/** Each Server's release, for a run on several (§3.7); [] for one. */
function planServers(mock: MockState, record: RunRecord): DeployPlanServer[] {
  if (record.legs.length < 2) return [];
  return legFolders(mock, record).map(([leg, folder]) => {
    const live = currentRelease(folder);
    return {
      serverId: leg.serverId,
      serverName: leg.serverName,
      releaseId: leg.releaseId,
      previous: live && { releaseId: live.releaseId, sha: live.sha },
      migrate: leg.migrate,
    };
  });
}

function planInput(mock: MockState, record: RunRecord): PlanInput {
  const { run, recipe } = record;
  const folder = folderOf(mock, record);
  const phase2 = { servers: planServers(mock, record), gates: [], upload: null };
  const now = mock.now().getTime();
  const live = currentRelease(folder);
  const previous = live && { releaseId: live.releaseId, sha: live.sha };
  const steps = run.steps
    .filter((step) => step.state === 'pending')
    .map(({ id, stage, command }): DeployPlanStep => ({ id, stage, command }));
  const rung = rungInfo(mock, run.projectId, run.environmentKey);
  if (run.kind === 'rollback') {
    const releaseId = run.releaseId ?? '';
    const sha = run.sha ?? fakeSha(releaseId);
    return {
      kind: 'rollback',
      ref: run.ref ?? releaseId,
      commit: commitOn(run.branch, sha, now) ?? {
        sha,
        subject: `Release ${releaseId}`,
        author: DEPLOY_USER,
        at: run.startedAt,
      },
      commits: [],
      moreCommits: 0,
      previous,
      releaseId,
      migrations: unpreviewed('none'),
      steps,
      warnings: [
        (live?.migrationsRan ?? 0) > 0 && 'migrationsNotUndone',
        recipe.healthCheck === null && 'noHealthCheck',
      ],
      serverReaches: [],
      rung,
      recipeChanged: null,
      ...phase2,
    };
  }
  const ref = run.ref ?? record.environmentBranch;
  const commits = branchCommits(ref, now);
  const liveSha =
    recipe.strategy === 'script'
      ? (folder.history.find((h) => h.outcome === 'succeeded' && h.kind === 'deploy')?.sha ?? null)
      : (live?.sha ?? null);
  const migrations = migrationsFor(mock, record, folder);
  const changes = recipeChanged(
    deployStore(mock).lastRecipes.get(environmentKeyOf(run.projectId, run.environmentKey)),
    recipeText(record),
  );
  const flagged = migrations.pending.some((m) => m.statements.some((s) => s.flags.length > 0));
  return {
    kind: 'deploy',
    ref,
    // The script strategy fetches nothing and builds no release.
    commit: recipe.strategy === 'script' ? null : commits[0]!,
    ...commitsSince(commits, liveSha),
    previous: recipe.strategy === 'script' ? null : previous,
    releaseId: recipe.strategy === 'script' ? null : (run.releaseId ?? null),
    migrations,
    steps,
    warnings: [
      ref !== record.environmentBranch && 'notEnvironmentBranch',
      flagged && 'destructiveMigrations',
      recipe.strategy === 'releases' && recipe.healthCheck === null && 'noHealthCheck',
      (migrations.status === 'notPreviewed' || migrations.status === 'failed') && 'noMigrationPreview',
      changes !== null && 'recipeChanged',
    ],
    serverReaches: serverReaches(recipe),
    // A failed preview is approved at the typed rung at least; where the rung came from stays as it was.
    rung: migrations.status === 'failed' ? { ...rung, rung: stricterRung(rung.rung, 'typed') } : rung,
    recipeChanged: changes,
    ...phase2,
  };
}

/** The run's plan as it stands now, with a new hash. */
export function buildPlan(mock: MockState, record: RunRecord): Promise<DeployPlan> {
  return finishPlan(
    planInput(mock, record),
    {
      serverId: record.serverId,
      path: record.run.path,
      recipe: record.recipe,
      revision: mock.runtimeId('deploy-plan'),
    },
    mock.now().getTime(),
  );
}

/** Registers the plan as the approval's preview (§3.6). */
export function registerPlan(mock: MockState, record: RunRecord): void {
  const { plan } = record.run;
  if (plan === null) return;
  registerPreview(mock, {
    applet: 'deploy',
    riskClass: 'deploy',
    target: labelOf(record.run),
    payloadHash: plan.hash,
    summary: approvalSummary(plan, labelOf(record.run)),
  });
}
