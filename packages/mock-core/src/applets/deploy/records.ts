import { brand } from '@suite/brand';
import {
  formatDeepLink,
  type DeployRun,
  type DeployTimelineData,
  type TimelineOutcome,
} from '@suite/contracts';

import { postNotification } from '#mock-core/runtime/notifications';
import { projectView } from '#mock-core/runtime/projects';
import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline, type TimelineInput } from '#mock-core/runtime/timeline';
import { DEPLOY_USER } from './canned';
import type { FakeDeployFolder, RunRecord } from './store';

// What a run leaves behind (deploy applet design §3.3, §3.9): the Project timeline's start and finish entries, the
// notifications, and the line in the server's history.jsonl.

/** `text`, then the Project environment it is for, as a notification names it: "site apply · web-1 · shop · Staging". */
export function withEnvironment(
  mock: MockState,
  text: string,
  projectId: string | null,
  environmentKey: string | null,
): string {
  const record = projectId === null ? undefined : mock.projectRecords.get(projectId);
  const environment = record && projectView(mock, record).environments.find((e) => e.key === environmentKey);
  return record && environment ? `${text} · ${record.name} · ${environment.name}` : text;
}

/** deploy.openDeploy for the run, in its Project environment. */
export function deployLink(record: Pick<RunRecord, 'run' | 'labels'>): string {
  return formatDeepLink(
    {
      commandId: 'deploy.openDeploy',
      project: record.labels.linkProject,
      env: record.run.environmentKey,
      payload: { deployId: record.run.deployId },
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

/** The entry's data: ids and names only, never output. */
export function timelineData(run: DeployRun): DeployTimelineData {
  const pending = run.plan?.migrations.status === 'pending' ? run.plan.migrations.pending : null;
  return {
    deployId: run.deployId,
    kind: run.kind,
    strategy: run.strategy,
    server: run.serverName,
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
    ...(run.servers.length > 1 ? { servers: run.servers.map((leg) => leg.serverName) } : {}),
  };
}

/** The run's entry as it stands: outcome null while it runs ("interrupted" if nothing follows). */
export function timelineEntry(record: Pick<RunRecord, 'run' | 'labels'>): TimelineInput {
  const { run } = record;
  const what =
    run.kind === 'rollback'
      ? `rollback to ${run.releaseId ?? '?'}`
      : `deploy ${run.branch ?? run.ref ?? '?'}@${(run.sha ?? '').slice(0, 7)}`;
  return {
    projectId: run.projectId,
    environmentKey: run.environmentKey,
    applet: 'deploy',
    kind: run.kind,
    outcome: run.finishedAt === null ? null : (OUTCOMES[run.state] ?? null),
    summary: `${what} · ${run.serverName}:${run.path}`,
    targetRef: run.deployId,
    rung: run.plan?.rung.rung ?? null,
    rungSource: run.plan?.rung.source ?? null,
    link: deployLink(record),
    data: { ...timelineData(run) },
  };
}

/** Appends the run's entry: when activation starts, and again when the run finishes. */
export function recordTimeline(mock: MockState, record: RunRecord): void {
  try {
    appendTimeline(mock, timelineEntry(record));
    record.recorded = true;
  } catch {
    // As the approval recorder: recording never fails a run (the Project may have gone meanwhile).
  }
}

const stepName = (id: string): string => id.replace(':', ' ');

/** "Deploy to shop · Production finished", "… failed at 'build 2'", "… is ready for your approval". */
export function notify(mock: MockState, record: RunRecord, what: 'finished' | 'failed' | 'waiting'): void {
  const { run, labels } = record;
  const subject =
    run.kind === 'rollback'
      ? `Rollback of ${labels.project} · ${labels.environment}`
      : `Deploy to ${labels.project} · ${labels.environment}`;
  const title =
    what === 'finished'
      ? `${subject} finished`
      : what === 'failed'
        ? `${subject} failed${run.failedStep === null ? '' : ` at '${stepName(run.failedStep)}'`}`
        : `${subject} is ready for your approval`;
  const ref = run.kind === 'rollback' ? run.releaseId : (run.branch ?? run.ref);
  try {
    postNotification(mock, {
      applet: 'deploy',
      level: what === 'finished' ? 'success' : what === 'failed' ? 'error' : 'info',
      title,
      body: `${ref ?? '?'}@${(run.sha ?? '').slice(0, 7)} · ${run.serverName}:${run.path}`,
      link: deployLink(record),
      projectId: run.projectId,
      environmentKey: run.environmentKey,
    });
  } catch {
    // A notification never fails a run.
  }
}

/** The fake server's history.jsonl holds more than deploy.releases.list returns, which then says `truncated`. */
const HISTORY_KEPT = 1000;

/** One line of the server's history.jsonl, newest first. */
export function recordHistory(folder: FakeDeployFolder, run: DeployRun): void {
  if (run.state !== 'succeeded' && run.state !== 'failed' && run.state !== 'cancelled') return;
  folder.history.unshift({
    deployId: run.deployId,
    kind: run.kind,
    releaseId: run.releaseId,
    sha: run.sha,
    branch: run.branch,
    by: DEPLOY_USER,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? run.startedAt,
    outcome: run.state,
  });
  folder.history.splice(HISTORY_KEPT);
}
