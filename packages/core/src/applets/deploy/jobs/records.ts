import { brand } from '@suite/brand';
import {
  formatDeepLink,
  isSuiteError,
  type ServerChangeSet,
  type ServerChangeTimelineData,
  type ServerJob,
  type ServerJobState,
  type ServerJobStepId,
  type SuiteError,
  type TimelineOutcome,
} from '@suite/contracts';

import type { NotificationsService } from '#core/notifications/service';
import type { Logger } from '#core/services';
import type { TimelineService } from '#core/timeline/service';
import { summaryLine } from '#core/timeline/text';
import type { JobOutcome } from './protocol';

// What a Server change job is as a record (deploy Phase 2 plan §2 choice 8, §5.6): its steps, the change set it
// applied and how it ended, and what it leaves behind: a `serverChange` timeline entry when it was for a Project
// environment, and a notification that opens the Server page at it. Entries and notifications carry names, paths and
// ids, never a file's contents. {brand} never stores the Let's Encrypt email (Q6, review of #263): a job record keeps
// its change set without it.

/** What a job record shows where the change set had the Let's Encrypt email. */
export const EMAIL_NOT_STORED = '[not stored]';

/** The change set as a job record keeps it: the Let's Encrypt email gone from the request, the argv and the files. */
export function withoutEmail(changeSet: ServerChangeSet): ServerChangeSet {
  const { request } = changeSet;
  if (request.area !== 'tls' || request.email === undefined) return structuredClone(changeSet);
  const { email, ...kept } = request;
  const scrub = (text: string): string => text.replaceAll(email, EMAIL_NOT_STORED);
  return {
    ...structuredClone(changeSet),
    request: kept,
    operations: changeSet.operations.map((op) => {
      if (op.kind === 'command') return { ...op, argv: op.argv.map(scrub) };
      if (op.kind === 'file')
        return {
          ...op,
          before: op.before === null ? null : scrub(op.before),
          after: op.after === null ? null : scrub(op.after),
          diff: scrub(op.diff),
        };
      return structuredClone(op);
    }),
  };
}

/** A new, running job for the change set, with the steps its script runs. */
export function newJob(
  changeSet: ServerChangeSet,
  jobId: string,
  steps: readonly ServerJobStepId[],
  startedAt: string,
): ServerJob {
  const { request } = changeSet;
  return {
    jobId,
    serverId: changeSet.serverId,
    serverName: changeSet.serverName,
    area: request.area,
    action: 'action' in request ? request.action : 'apply',
    projectId: 'projectId' in request ? request.projectId : null,
    environmentKey: 'environmentKey' in request ? request.environmentKey : null,
    state: 'running',
    startedAt,
    finishedAt: null,
    failedStep: null,
    reverted: false,
    steps: steps.map((id) => ({ id, state: 'pending', startedAt: null, durationMs: null, exitCode: null })),
    changeSet: withoutEmail(changeSet),
    error: null,
    failedTail: null,
    guardDeadline: null,
  };
}

/** The state a job ends in. */
export const endState = (outcome: JobOutcome): ServerJobState =>
  outcome.result === 'ok'
    ? 'succeeded'
    : outcome.result === 'cancelled'
      ? 'cancelled'
      : outcome.reverted
        ? 'reverted'
        : 'failed';

/** Why a job ended other than in success: a refusal with its reason, a timeout or a failed step. */
export function jobError(job: Pick<ServerJob, 'serverName'>, outcome: JobOutcome): SuiteError | null {
  const refused = (reason: string, message: string, hint: string): SuiteError => ({
    code: 'INVALID_INPUT',
    message,
    hint,
    retryable: false,
    data: { reason },
  });
  switch (outcome.reason) {
    case 'serverLocked':
      return refused(
        'serverLocked',
        `Another change holds the lock on ${job.serverName}: nothing was changed`,
        'Wait for it to finish, then apply again.',
      );
    case 'changedSincePlan':
      return refused(
        'changedSincePlan',
        `A file changed on ${job.serverName} since these changes were made: nothing was written`,
        'Review the changes again to see the file as it is now.',
      );
    case 'killed':
      return {
        code: 'TOOL_FAILED',
        message: `The job didn’t stop in time and was killed: files it changed on ${job.serverName} may not be restored`,
        hint: 'Check the Server page for files that differ from the project file.',
        retryable: false,
      };
    case null:
      break;
  }
  const restored = outcome.reverted ? ', and the files were restored' : '';
  if (outcome.result === 'timeout')
    return { code: 'TIMEOUT', message: `The job ran past its time limit${restored}`, retryable: false };
  if (outcome.result === 'failed')
    return {
      code: 'TOOL_FAILED',
      message: `${outcome.failedStep ?? 'The job'} exited with code ${outcome.exitCode ?? 'unknown'}${restored}`,
      retryable: false,
    };
  return null;
}

/** deploy.openServer at the job. */
export const jobLink = (job: Pick<ServerJob, 'serverId' | 'jobId'>): string =>
  formatDeepLink(
    { commandId: 'deploy.openServer', payload: { serverId: job.serverId, jobId: job.jobId } },
    brand.executableName,
  );

const OUTCOMES: Partial<Record<ServerJobState, TimelineOutcome>> = {
  succeeded: 'ok',
  failed: 'failed',
  reverted: 'failed',
  cancelled: 'cancelled',
};

export function timelineData(job: ServerJob): ServerChangeTimelineData {
  return {
    jobId: job.jobId,
    server: job.serverName,
    area: job.area,
    action: job.action,
    files: job.changeSet.operations.flatMap((op) => (op.kind === 'file' ? [op.path] : [])),
    outcome:
      job.state === 'succeeded' || job.state === 'cancelled' || job.state === 'reverted'
        ? job.state
        : 'failed',
  };
}

/** Records a finished job: its timeline entry (for a Project environment) and its notification. Never throws. */
export function createJobRecorder(deps: {
  timeline: Pick<TimelineService, 'append'>;
  notifications: Pick<NotificationsService, 'post'>;
  logger: Logger;
}): (job: ServerJob) => void {
  const warn = (what: string, job: ServerJob, error: unknown): void =>
    deps.logger.warn(what, { jobId: job.jobId, code: isSuiteError(error) ? error.code : undefined });
  return (job) => {
    const subject = `Changes to ${job.serverName}`;
    const what = `${job.area} ${job.action} · ${job.serverName}`;
    try {
      deps.notifications.post({
        applet: 'deploy',
        level: job.state === 'succeeded' ? 'success' : job.state === 'cancelled' ? 'info' : 'error',
        title:
          job.state === 'succeeded'
            ? `${subject} applied`
            : job.state === 'cancelled'
              ? `${subject} cancelled`
              : job.state === 'reverted'
                ? `${subject} were reverted`
                : `${subject} failed`,
        body: what,
        link: jobLink(job),
        projectId: job.projectId,
        environmentKey: job.environmentKey,
      });
    } catch (error) {
      warn('A server job notification failed', job, error);
    }
    if (job.projectId === null || job.environmentKey === null) return;
    try {
      deps.timeline.append({
        projectId: job.projectId,
        environmentKey: job.environmentKey,
        applet: 'deploy',
        kind: 'serverChange',
        outcome: OUTCOMES[job.state] ?? null,
        summary: summaryLine(what),
        targetRef: job.jobId,
        rung: job.changeSet.rung.rung,
        rungSource: job.changeSet.rung.source,
        link: jobLink(job),
        data: { ...timelineData(job) },
      });
    } catch (error) {
      // The Project may be gone, or not this machine's: recording never fails a job.
      warn('Recording a server job on the timeline failed', job, error);
    }
  };
}
