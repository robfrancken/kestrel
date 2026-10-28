import type { SmokeRun, SmokeRunSummary } from '@suite/contracts';
import { onScopeDispose, shallowRef, watch, type Ref } from 'vue';

import { useShell } from '#app/shell/use-shell';
import { useTargetsStore } from '../stores/targets';
import { tryCore } from './context';

// An environment's smoke runs (deploy Phase 4 plan §3.1.2), or one deploy's: the list (deploy.smoke.list, the last 10)
// and the run on screen with its results (deploy.smoke.get). deploy.smoke.changed goes to every window, so a run started
// anywhere, or after a deploy, lands here, and the run on screen follows each check as it ends. The newest run shows
// unless the user picked another. Nothing runs until start(), which the Run button calls.

export interface SmokeScope {
  projectId: string | null;
  environmentKey: string;
  /** One deploy's runs only (the run view); null: the environment's (the Smoke checks tab). */
  deployId: string | null;
}

export interface SmokeRuns {
  runs: Ref<SmokeRunSummary[]>;
  shown: Ref<SmokeRun | null>;
  starting: Ref<boolean>;
  select(smokeRunId: string): Promise<void>;
  /** Runs the recipe's checks against `deployId` (main's box first when the recipe isn't allowed yet). */
  start(deployId: string): Promise<void>;
}

const newestFirst = (a: SmokeRunSummary, b: SmokeRunSummary): number =>
  b.startedAt.localeCompare(a.startedAt);

export function useSmokeRuns(scope: () => SmokeScope): SmokeRuns {
  const ctx = useShell();
  const targets = useTargetsStore();
  const runs = shallowRef<SmokeRunSummary[]>([]);
  const shown = shallowRef<SmokeRun | null>(null);
  const starting = shallowRef(false);
  /** The run the user picked from the list; null: follow the newest. */
  let picked: string | null = null;
  let listed = 0;
  let fetched = 0;

  const mine = (run: SmokeRunSummary): boolean => {
    const { projectId, environmentKey, deployId } = scope();
    return (
      run.projectId === projectId &&
      run.environmentKey === environmentKey &&
      (deployId === null || run.deployId === deployId)
    );
  };

  async function select(smokeRunId: string): Promise<void> {
    const ask = (fetched += 1);
    const run = await tryCore('deploy.error.smokeLoad', () => ctx.core.deploy.smoke.get({ smokeRunId }));
    if (ask === fetched && run && mine(run)) shown.value = run;
  }

  /** The run to show: the picked one while it is listed, else the newest. */
  function follow(): void {
    const id = runs.value.find((run) => run.smokeRunId === picked)?.smokeRunId ?? runs.value[0]?.smokeRunId;
    if (id === undefined) shown.value = null;
    else void select(id);
  }

  async function load(): Promise<void> {
    const { projectId, environmentKey } = scope();
    const ask = (listed += 1);
    picked = null;
    runs.value = [];
    shown.value = null;
    if (projectId === null) return;
    const found = await tryCore('deploy.error.smokeLoad', () =>
      ctx.core.deploy.smoke.list({ projectId, environmentKey }),
    );
    if (ask !== listed || !found) return;
    runs.value = found.runs.filter(mine).sort(newestFirst);
    follow();
  }

  async function start(deployId: string): Promise<void> {
    if (starting.value) return;
    starting.value = true;
    try {
      const smokeRunId = await targets.smoke(scope().environmentKey, deployId);
      if (smokeRunId === undefined) return;
      picked = null;
      await select(smokeRunId);
    } finally {
      starting.value = false;
    }
  }

  watch(
    () => {
      const { projectId, environmentKey, deployId } = scope();
      return [projectId, environmentKey, deployId];
    },
    () => void load(),
    { immediate: true },
  );
  onScopeDispose(
    ctx.core.on('deploy.smoke.changed', ({ run }) => {
      if (!mine(run)) return;
      runs.value = [run, ...runs.value.filter((r) => r.smokeRunId !== run.smokeRunId)].sort(newestFirst);
      if (picked === null || picked === run.smokeRunId) follow();
    }),
  );

  return {
    runs,
    shown,
    starting,
    select: (smokeRunId) => {
      picked = smokeRunId;
      return select(smokeRunId);
    },
    start,
  };
}
