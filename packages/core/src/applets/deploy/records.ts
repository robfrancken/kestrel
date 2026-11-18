import type { DeployPlan, DeployRun, DeployRunSummary, DeployTimelineGate } from '@suite/contracts';

import type { Logger } from '#core/services';
import type { AppStore, StoredDeployRun } from '#core/store/types';
import { recipeText } from './plan';
import type { ResolvedDeployRecipe } from './recipe';

// The local records of deploy runs (deploy applet design §3.9): what the store keeps of a run (its steps, the plan's
// hash and migrations without bindings, the recipe it resolved), pruned to deploy.historyLimit per Project, and the
// views the API returns. The plans of recently finished runs stay in memory, since the store keeps only their hash.

/** Finished runs whose plan the core keeps for deploy.runs.get. */
const PLANS_KEPT = 100;

export interface RunRecords {
  summaryOf: (run: Omit<DeployRun, 'plan'>) => DeployRunSummary;
  /** The run as the API returns it: `serverId`, and each leg's, is null once the Server record is gone. */
  view: (run: DeployRun) => DeployRun;
  /** `gates`: what the approval went on (WP 15.8), kept for the finish entry of a run that re-attaches. */
  save(run: DeployRun, recipe: ResolvedDeployRecipe, gates?: DeployTimelineGate[]): void;
  prune(projectId: string): void;
  /** Keeps a finished run's plan for deploy.runs.get. */
  keepPlan(deployId: string, plan: DeployPlan | null): void;
  planOf(deployId: string): DeployPlan | null;
}

/** The plan's migrations as the store keeps them: SQL text, no bindings (§3.9). */
const storedMigrations = (plan: DeployPlan | null): StoredDeployRun['migrations'] =>
  plan === null
    ? null
    : {
        ...plan.migrations,
        pending: plan.migrations.pending.map((m) => ({
          name: m.name,
          statements: m.statements.map((s) => ({ ...s, bindings: [] })),
        })),
      };

export function createRunRecords(deps: { store: AppStore; logger: Logger }): RunRecords {
  const { store, logger } = deps;
  const plans = new Map<string, DeployPlan>();
  const serverIdOf = (run: Pick<DeployRun, 'serverId'>): string | null =>
    run.serverId !== null && store.servers.get(run.serverId) ? run.serverId : null;

  return {
    summaryOf: (run) => ({
      deployId: run.deployId,
      projectId: run.projectId,
      environmentKey: run.environmentKey,
      kind: run.kind,
      strategy: run.strategy,
      serverId: serverIdOf(run),
      serverName: run.serverName,
      path: run.path,
      branch: run.branch,
      sha: run.sha,
      commitSubject: run.commitSubject,
      releaseId: run.releaseId,
      state: run.state,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      failedStep: run.failedStep,
      revertedTo: run.revertedTo,
      live: run.live,
      serverCount: run.serverCount,
      partial: run.partial,
    }),

    view: (run) => ({
      ...structuredClone(run),
      serverId: serverIdOf(run),
      servers: run.servers.map((leg) => ({ ...structuredClone(leg), serverId: serverIdOf(leg) })),
    }),

    save({ plan, ...run }, recipe, gates = []) {
      store.deployRuns.put({
        run: structuredClone(run),
        planHash: plan?.hash ?? null,
        migrations: storedMigrations(plan),
        recipe: recipeText(recipe),
        gates: structuredClone(gates),
      });
    },

    prune(projectId) {
      try {
        store.deployRuns.prune(projectId, store.settings.get()['deploy.historyLimit']);
      } catch (error) {
        logger.warn('Pruning deploy runs failed', {
          error: error instanceof Error ? error.name : typeof error,
        });
      }
    },

    keepPlan(deployId, plan) {
      if (plan === null) return;
      plans.set(deployId, plan);
      while (plans.size > PLANS_KEPT) {
        const oldest = plans.keys().next().value;
        if (oldest === undefined) break;
        plans.delete(oldest);
      }
    },

    planOf: (deployId) => plans.get(deployId) ?? null,
  };
}
