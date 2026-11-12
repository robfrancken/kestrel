import type { DeployRunSummary } from '@suite/contracts';

import type { FeatureContext, HomeLine, HomeNotice } from '#app/shell/types';
import { useRecentDeploysStore } from '../stores/recent';
import { useTargetsStore } from '../stores/targets';

// The deploy applet's row on Home (UI design pass §3, board Home): the window's Project's newest run in words ("The
// last deploy to Staging failed"), and a notice while it failed or waits for your approval, whose button opens it.
// Returns the function that removes it.
export function registerHomeTool(ctx: FeatureContext): () => void {
  const recent = useRecentDeploysStore();
  const targets = useTargetsStore();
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

  const state = (): HomeLine | null => {
    const found = latest();
    if (found === undefined) return null;
    if (found === null) return { text: t('deploy.home.none') };
    const { run, environment } = found;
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

  return ctx.home.tool({ applet: 'deploy', state, notice });
}
