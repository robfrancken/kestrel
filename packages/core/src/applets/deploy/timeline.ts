import { brand } from '@suite/brand';
import {
  formatDeepLink,
  isSuiteError,
  type DeployRun,
  type DeployTimelineData,
  type DeployTimelineGate,
  type TimelineOutcome,
} from '@suite/contracts';

import type { NotificationsService } from '#core/notifications/service';
import type { Logger } from '#core/services';
import type { AppStore } from '#core/store/types';
import type { TimelineService } from '#core/timeline/service';
import { summaryLine } from '#core/timeline/text';

// What a run leaves in the Project (deploy applet design §3.9, DEPLOY-13): a timeline entry when it starts changing the
// server (outcome null, so a crash shows as interrupted) and one with the same targetRef when it finishes, in every
// environment, since the timeline is the deploy history; and the notifications for a finished, failed or waiting run.
// Entries and notifications carry ids and names only, never output. Recording never fails a run.

/** What notifications and links name: the Project (its project-file name for links) and the environment. */
export interface RunLabels {
  project: string;
  linkProject: string;
  environment: string;
}

/** `text`, then the Project environment it is for, as a notification names it: "tls issue · web-1 · Shop · Staging". */
export function withEnvironment(
  store: Pick<AppStore, 'projects'>,
  text: string,
  projectId: string | null,
  environmentKey: string | null,
): string {
  const project = projectId === null ? null : store.projects.get(projectId);
  const environment = project?.data.environments.find((e) => e.key === environmentKey);
  return project && environment ? `${text} · ${project.data.name} · ${environment.name}` : text;
}

export interface DeployRecorder {
  /** The run started changing the server: activation, a rollback or a script deploy. */
  /** `gates`: the release gates the approval went on, with any override (WP 15.8). */
  started(run: DeployRun, labels: RunLabels, gates?: DeployTimelineGate[]): void;
  finished(run: DeployRun, labels: RunLabels, gates?: DeployTimelineGate[]): void;
  notify(run: DeployRun, labels: RunLabels, what: 'finished' | 'failed' | 'waiting'): void;
}

/** deploy.openDeploy for the run, in its Project environment. */
export function deployLink(run: Pick<DeployRun, 'deployId' | 'environmentKey'>, labels: RunLabels): string {
  return formatDeepLink(
    {
      commandId: 'deploy.openDeploy',
      project: labels.linkProject,
      env: run.environmentKey,
      payload: { deployId: run.deployId },
    },
    brand.executableName,
  );
}

const OUTCOMES: Partial<Record<DeployRun['state'], TimelineOutcome>> = {
  succeeded: 'ok',
  failed: 'failed',
  cancelled: 'cancelled',
  discarded: 'cancelled',
};

/** The Servers a run went to (deploy Phase 2 plan §3.7): its own, or every leg's, the migrate one first. */
const serverNames = (run: DeployRun): string[] =>
  run.servers.length > 1 ? run.servers.map((leg) => leg.serverName) : [run.serverName];

/** `web-1:/var/www/shop`, `web-1, web-2:/var/www/shop`. */
const where = (run: DeployRun): string => `${serverNames(run).join(', ')}:${run.path}`;

/** The entry's data: ids and names only, and the release gates the approval went on. */
export function timelineData(run: DeployRun, gates: DeployTimelineGate[] = []): DeployTimelineData {
  const pending = run.plan?.migrations.status === 'pending' ? run.plan.migrations.pending : null;
  return {
    deployId: run.deployId,
    kind: run.kind,
    strategy: run.strategy,
    server: run.serverName,
    ...(run.servers.length > 1 ? { servers: serverNames(run) } : {}),
    path: run.path,
    branch: run.branch,
    sha: run.sha,
    releaseId: run.releaseId,
    previousReleaseId: run.previousReleaseId,
    migrations: pending && {
      count: pending.length,
      destructive: pending.flatMap((m) => m.statements).filter((s) => s.flags.length > 0).length,
    },
    approvalId: run.approvalId,
    failedStep: run.failedStep,
    revertedTo: run.revertedTo,
    durationMs:
      run.finishedAt === null ? null : Math.max(0, Date.parse(run.finishedAt) - Date.parse(run.startedAt)),
    ...(gates.length > 0 ? { gates } : {}),
  };
}

/** `deploy main@a1b2c3d`, `rollback to 20261020-104212-a1b2c3d`. */
const what = (run: DeployRun): string =>
  run.kind === 'rollback'
    ? `rollback to ${run.releaseId ?? '?'}`
    : `deploy ${run.branch ?? run.ref ?? '?'}${run.sha === null ? '' : `@${run.sha.slice(0, 7)}`}`;

const stepName = (id: string): string => id.replace(':', ' ');

export function createDeployRecorder(deps: {
  timeline: Pick<TimelineService, 'append'>;
  notifications: Pick<NotificationsService, 'post'>;
  logger: Logger;
}): DeployRecorder {
  const append = (run: DeployRun, labels: RunLabels, gates?: DeployTimelineGate[]): void => {
    try {
      deps.timeline.append({
        projectId: run.projectId,
        environmentKey: run.environmentKey,
        applet: 'deploy',
        kind: run.kind,
        outcome: run.finishedAt === null ? null : (OUTCOMES[run.state] ?? null),
        summary: summaryLine(`${what(run)} · ${where(run)}`),
        targetRef: run.deployId,
        rung: run.plan?.rung.rung ?? null,
        rungSource: run.plan?.rung.source ?? null,
        link: deployLink(run, labels),
        data: { ...timelineData(run, gates) },
      });
    } catch (error) {
      // The Project may have gone meanwhile; the approval recorder behaves the same.
      deps.logger.warn('Recording a deploy on the timeline failed', {
        deployId: run.deployId,
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
  };

  return {
    started: append,
    finished: append,
    notify(run, labels, kind) {
      const subject =
        run.kind === 'rollback'
          ? `Rollback of ${labels.project} · ${labels.environment}`
          : `Deploy to ${labels.project} · ${labels.environment}`;
      const title =
        kind === 'finished'
          ? `${subject} finished`
          : kind === 'failed'
            ? `${subject} failed${run.failedStep === null ? '' : ` at '${stepName(run.failedStep)}'`}`
            : `${subject} is ready for your approval`;
      try {
        deps.notifications.post({
          applet: 'deploy',
          level: kind === 'finished' ? 'success' : kind === 'failed' ? 'error' : 'info',
          title,
          body: `${what(run)} · ${where(run)}`,
          link: deployLink(run, labels),
          projectId: run.projectId,
          environmentKey: run.environmentKey,
        });
      } catch (error) {
        deps.logger.warn('A deploy notification failed', {
          deployId: run.deployId,
          code: isSuiteError(error) ? error.code : undefined,
        });
      }
    },
  };
}
