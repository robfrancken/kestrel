import type { DeployPending, DeployRunState, DeployRunSummary } from '@suite/contracts';
import { shallowRef, watch } from 'vue';

import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext, HomeLine, HomeNotice, HomeStat } from '#app/shell/types';
import { useRecentDeploysStore } from '../stores/recent';
import { useTargetsStore } from '../stores/targets';
import { commitsBehind } from './pending';

// The deploy applet's row and stat tile on Home (UI design pass §3, board Home v2): the window's Project's newest run in words ("The
// last deploy to Staging failed"), and a notice while it failed or waits for your approval, whose button opens it.
// Once that run has gone out (or was cancelled or discarded), the row says how far its environment is behind instead
// ("Staging is 2 commits behind", UI-3b): deploy.pending reads the Server's live release, so Home asks once per visit,
// for that run's environment, and keeps the run's line while the answer is missing, can't say, or follows an older run.
// Returns the function that removes it.

/** Runs whose own line stays: one under way (what waits is about to change) and one that failed. Home doesn't ask. */
const KEEPS_ITS_LINE: ReadonlySet<DeployRunState> = new Set([
  'preparing',
  'awaitingApproval',
  'running',
  'detached',
  'failed',
]);

export function registerHomeTool(ctx: FeatureContext): () => void {
  const recent = useRecentDeploysStore();
  const targets = useTargetsStore();
  const workspace = useWorkspaceStore();
  const t = (key: string, params?: Record<string, unknown>, plural?: number): string =>
    ctx.i18n.t(key, params, plural);

  /** The Project's newest run, and its environment's name; undefined without a Project, null without a run. */
  const latest = (): { run: DeployRunSummary; environment: string } | null | undefined => {
    const projectId = targets.projectId;
    if (projectId === null) return undefined;
    const run = recent.runs.find((r) => r.projectId === projectId);
    if (!run) return null;
    const environment =
      recent.projects.get(projectId)?.environments.find((e) => e.key === run.environmentKey)?.name ??
      run.environmentKey;
    return { run, environment };
  };

  /** What waits to go out, with the run it was read after. */
  const pending = shallowRef<{ deployId: string; pending: DeployPending } | null>(null);
  let askedThisVisit = false;
  const stopReading = watch(
    () => [workspace.home && workspace.page === null, latest()?.run] as const,
    ([shown, run]) => {
      if (!shown) {
        askedThisVisit = false;
        return;
      }
      if (askedThisVisit || !run || KEEPS_ITS_LINE.has(run.state)) return;
      askedThisVisit = true;
      const { deployId, projectId, environmentKey } = run;
      void ctx.core.deploy.pending({ projectId, environmentKey }).then(
        (found) => (pending.value = { deployId, pending: found }),
        () => (pending.value = null),
      );
    },
    { immediate: true },
  );

  /** How many commits the run's environment is behind, once read after that run; null while that isn't known. */
  const commitsBehindAfter = (run: DeployRunSummary): number | null => {
    const read = pending.value;
    if (read?.deployId !== run.deployId || KEEPS_ITS_LINE.has(run.state)) return null;
    return commitsBehind(read.pending);
  };

  const behind = (run: DeployRunSummary, environment: string): HomeLine | null => {
    const n = commitsBehindAfter(run);
    if (n === null) return null;
    return n === 0
      ? { text: t('deploy.home.upToDate', { environment }), tone: 'success' }
      : { text: t('deploy.home.behind', { environment, count: n }, n) };
  };

  const state = (): HomeLine | null => {
    const found = latest();
    if (found === undefined) return null;
    if (found === null) return { text: t('deploy.home.none') };
    const { run, environment } = found;
    const waiting = behind(run, environment);
    if (waiting) return waiting;
    const text = t(`deploy.home.state.${run.state}`, { environment });
    switch (run.state) {
      case 'succeeded':
        return { text, tone: 'success' };
      case 'failed':
        return { text, tone: 'danger' };
      case 'preparing':
      case 'running':
      case 'awaitingApproval':
      case 'detached':
        return { text, tone: 'warning' };
      default:
        return { text };
    }
  };

  const notice = (): HomeNotice | null => {
    const found = latest();
    if (!found || (found.run.state !== 'failed' && found.run.state !== 'awaitingApproval')) return null;
    const { run, environment } = found;
    const open = (): Promise<unknown> =>
      ctx.commands.execute('deploy.openDeploy', {
        projectId: run.projectId,
        environmentKey: run.environmentKey,
        payload: { deployId: run.deployId },
      });
    return run.state === 'failed'
      ? {
          tone: 'failed',
          text: t('deploy.home.failedNotice', { environment }),
          action: { label: 'deploy.home.seeWhatHappened', run: open },
        }
      : {
          tone: 'needsYou',
          text: t('deploy.home.approvalNotice', { environment }),
          action: { label: 'deploy.home.review', run: open },
        };
  };

  /** The stat tile: how far the newest run's environment is behind, with that environment as its badge. */
  const stat = (): HomeStat | null => {
    const found = latest();
    if (!found) return null;
    const n = commitsBehindAfter(found.run);
    if (n === null) return null;
    return {
      value: n,
      label: t('deploy.home.stat', { count: n }, n),
      badge: { text: found.environment, tone: n === 0 ? 'success' : 'warning' },
    };
  };

  const removeTool = ctx.home.tool({ applet: 'deploy', state, notice, stat });
  return () => {
    stopReading();
    removeTool();
  };
}
