import { brand } from '@suite/brand';
import {
  formatDeepLink,
  isSuiteError,
  type DeployRungInfo,
  type ProvisionRun,
  type ProvisionTimelineData,
  type TimelineOutcome,
} from '@suite/contracts';

import type { NotificationsService } from '#core/notifications/service';
import type { Logger } from '#core/services';
import type { AppStore } from '#core/store/types';
import type { TimelineService } from '#core/timeline/service';
import { summaryLine } from '#core/timeline/text';
import { withEnvironment } from '../timeline';

// What a provisioning run leaves behind (deploy Phase 3 plan §3.3): for a run started from a Project environment, a
// `provision` timeline entry when it starts (outcome null, so a crash shows as interrupted) and one when it ends; and a
// notification when it ends, that opens the run on the Server page. Its module jobs leave none of their own. Names and
// ids only, never output. Recording never fails a run.

export interface ProvisionRecorder {
  started(run: ProvisionRun, rung: DeployRungInfo): void;
  finished(run: ProvisionRun, rung: DeployRungInfo): void;
}

/** deploy.openServer at the run, or at the Server's Provision tab: it reads, and never continues a run. */
export const provisionLink = (run: { serverId: string; provisionId?: string }): string =>
  formatDeepLink(
    {
      commandId: 'deploy.openServer',
      payload: {
        serverId: run.serverId,
        ...(run.provisionId === undefined ? {} : { provisionId: run.provisionId }),
      },
    },
    brand.executableName,
  );

const OUTCOMES: Partial<Record<ProvisionRun['state'], TimelineOutcome>> = {
  succeeded: 'ok',
  failed: 'failed',
  cancelled: 'cancelled',
};

/** "Provisioning web-1 finished", "… failed at ‘php’", "… stopped: SSH changes were reverted". */
function titleOf(run: ProvisionRun): string {
  const subject = `Provisioning ${run.serverName}`;
  const reason = (run.error?.data as { reason?: unknown } | undefined)?.reason;
  if (run.state === 'succeeded') return `${subject} finished`;
  if (run.state === 'cancelled') return `${subject} cancelled`;
  if (reason === 'sshReverted') return `${subject} stopped: SSH changes were reverted`;
  if (reason === 'firewallReverted') return `${subject} stopped: the firewall changes were reverted`;
  return `${subject} failed at ‘${run.failedModule ?? 'the start'}’`;
}

export function createProvisionRecorder(deps: {
  timeline: Pick<TimelineService, 'append'>;
  notifications: Pick<NotificationsService, 'post'>;
  /** Names the run's Project environment in its notification. */
  store: Pick<AppStore, 'projects'>;
  logger: Logger;
  now: () => Date;
}): ProvisionRecorder {
  const warn = (what: string, run: ProvisionRun, error: unknown): void =>
    deps.logger.warn(what, {
      provisionId: run.provisionId,
      code: isSuiteError(error) ? error.code : undefined,
    });

  function entry(run: ProvisionRun, rung: DeployRungInfo, outcome: TimelineOutcome | null): void {
    if (run.projectId === null || run.environmentKey === null) return;
    // At the start, the run and its Server; at the end, ProvisionTimelineData.
    const data: Pick<ProvisionTimelineData, 'provisionId' | 'server'> | ProvisionTimelineData =
      outcome === null || (run.state !== 'succeeded' && run.state !== 'failed' && run.state !== 'cancelled')
        ? { provisionId: run.provisionId, server: run.serverName }
        : {
            provisionId: run.provisionId,
            server: run.serverName,
            modules: run.modules.filter((m) => m.state === 'succeeded').map((m) => m.id),
            outcome: run.state,
            durationMs: Math.max(0, deps.now().getTime() - Date.parse(run.startedAt)),
          };
    try {
      deps.timeline.append({
        projectId: run.projectId,
        environmentKey: run.environmentKey,
        applet: 'deploy',
        kind: 'provision',
        outcome,
        summary: summaryLine(`provision · ${run.serverName}`),
        targetRef: run.provisionId,
        rung: rung.rung,
        rungSource: rung.source,
        link: provisionLink(run),
        data: { ...data },
      });
    } catch (error) {
      // The Project may be gone, or not this machine's.
      warn('Recording a provisioning run on the timeline failed', run, error);
    }
  }

  return {
    started: (run, rung) => entry(run, rung, null),
    finished(run, rung) {
      try {
        deps.notifications.post({
          applet: 'deploy',
          level: run.state === 'succeeded' ? 'success' : run.state === 'cancelled' ? 'info' : 'error',
          title: titleOf(run),
          body: withEnvironment(
            deps.store,
            `provision · ${run.serverName}`,
            run.projectId,
            run.environmentKey,
          ),
          link: provisionLink(run),
          projectId: run.projectId,
          environmentKey: run.environmentKey,
        });
      } catch (error) {
        warn('A provisioning notification failed', run, error);
      }
      entry(run, rung, OUTCOMES[run.state] ?? 'failed');
    },
  };
}
