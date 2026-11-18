import { brand } from '@suite/brand';
import {
  formatDeepLink,
  isSuiteError,
  SECRET_NAME_PATTERN,
  type ServerChangeAction,
  type ServerChangeRequest,
  type ServerChangeSet,
  type ServerChangeTimelineData,
  type ServerJob,
  type ServerJobState,
  type ServerJobStepId,
  type SuiteError,
  type TimelineOutcome,
} from '@suite/contracts';

import type { NotificationsService } from '#core/notifications/service';
import { redact } from '#core/server/logger';
import type { Logger } from '#core/services';
import type { AppStore } from '#core/store/types';
import type { TimelineService } from '#core/timeline/service';
import { summaryLine } from '#core/timeline/text';
import { withEnvironment } from '../timeline';
import type { JobOutcome, RevertState } from './protocol';

// What a Server change job is as a record (deploy Phase 2 plan §2 choice 8, §5.6): its steps, the change set it
// applied and how it ended, and what it leaves behind: a `serverChange` timeline entry when it was for a Project
// environment, and a notification that opens the Server page at it. Entries and notifications carry names, paths and
// ids, never a file's contents. A record keeps its change set without the Let's Encrypt email ({brand} never stores
// it: Q6, review of #263) and with every secret-named setting in its file text masked (review of #273): a hand-edited
// pool or program file can hold `env[DB_PASSWORD]` or `environment=…`.

/** What a job record shows where the change set had the Let's Encrypt email. */
export const EMAIL_NOT_STORED = '[not stored]';

/** The Let's Encrypt email a change set carries (a TLS issue may), which no record keeps. */
export const emailOf = (changeSet: ServerChangeSet): string | null =>
  changeSet.request.area === 'tls' ? (changeSet.request.email ?? null) : null;

/** certbot's `--email <address>` and `--email=<address>`, in any case (review of #293). */
const EMAIL_ARGUMENT = /(--email(?:=|[ \t]+))[^\s'"]+/gi;

/**
 * `text` without `email`, in any case (review of #293), and without whatever follows certbot's `--email`, so a log
 * read or re-attached by a core that doesn't know the email still shows none.
 */
export function withoutEmail(text: string, email: string | null): string {
  const masked = text.replace(EMAIL_ARGUMENT, `$1${EMAIL_NOT_STORED}`);
  if (email === null || email === '') return masked;
  return masked.replace(new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), EMAIL_NOT_STORED);
}

/**
 * A setting whose name looks like a secret's (SECRET_NAME_PATTERN), and its value: `env[DB_PASSWORD] = x`,
 * `php_admin_value[mail.smtp_password] = 'x'`, `DB_PASSWORD="x"` inside Supervisor's `environment=` list, `KEY: x`.
 */
const SECRET_SETTING = new RegExp(
  `(?<key>[\\w.-]*(?:${SECRET_NAME_PATTERN.source})[\\w.-]*\\]?[ \\t]*[=:][ \\t]*)(?:"[^"\\n]*"|'[^'\\n]*'|[^\\s,;#]+)`,
  'gi',
);

/** Server text as a record may keep it: URL credentials (redact) and secret-named settings' values masked. */
export function maskSecrets(text: string): string {
  return (redact(text) as string).replace(SECRET_SETTING, (...args: unknown[]) => {
    const { key } = args.at(-1) as { key: string };
    return `${key}[redacted]`;
  });
}

/** The change set as a job record keeps it: no Let's Encrypt email, and the files' text masked (maskSecrets). */
export function storedChangeSet(changeSet: ServerChangeSet): ServerChangeSet {
  const email = emailOf(changeSet);
  const clean = (text: string): string => maskSecrets(withoutEmail(text, email));
  const request = structuredClone(changeSet.request);
  if (request.area === 'tls') delete request.email;
  return {
    ...structuredClone(changeSet),
    request,
    operations: changeSet.operations.map((op) => {
      if (op.kind === 'command') return { ...op, argv: op.argv.map((arg) => withoutEmail(arg, email)) };
      if (op.kind === 'file')
        return {
          ...op,
          before: op.before === null ? null : clean(op.before),
          after: op.after === null ? null : clean(op.after),
          diff: clean(op.diff),
        };
      return structuredClone(op);
    }),
  };
}

/**
 * The action a request names: its own, or for a request without one, `install` for updates, `reboot`, `restart`, and
 * `apply` for the rest (Keep live, a provisioning step).
 */
export const actionOf = (request: ServerChangeRequest): ServerChangeAction =>
  'action' in request
    ? request.action
    : request.area === 'updates'
      ? 'install'
      : request.area === 'reboot' || request.area === 'restart'
        ? request.area
        : 'apply';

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
    action: actionOf(request),
    projectId: 'projectId' in request ? request.projectId : null,
    environmentKey: 'environmentKey' in request ? request.environmentKey : null,
    state: 'running',
    startedAt,
    finishedAt: null,
    failedStep: null,
    reverted: false,
    steps: steps.map((id) => ({ id, state: 'pending', startedAt: null, durationMs: null, exitCode: null })),
    changeSet: storedChangeSet(changeSet),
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

/**
 * What a revert left, ending the sentence before it: `, and the files were restored`, or a sentence of its own when
 * the revert didn't finish (review of #284: a failed revert is said loudly).
 */
function revertText(revert: RevertState | null): string {
  switch (revert) {
    case null:
      return '';
    case 'restored':
      return ', and the files were restored';
    case 'checkFailed':
      return '. The files were restored, but they failed their check, so nothing was reloaded';
    case 'reloadFailed':
      return '. The files were restored, but reloading them failed';
    case 'restoreFailed':
      return ', and restoring the files failed: some may still hold the new text';
  }
}

/** Why a job ended other than in success: a refusal with its reason, a timeout, a failed step or a failed revert. */
export function jobError(
  job: Pick<ServerJob, 'serverName' | 'area'>,
  outcome: JobOutcome,
): SuiteError | null {
  const refused = (reason: string, message: string, hint: string): SuiteError => ({
    code: 'INVALID_INPUT',
    message,
    hint,
    retryable: false,
    data: { reason },
  });
  const { revert } = outcome;
  const unfinished = revert !== null && revert !== 'restored';
  const failed = (code: 'TOOL_FAILED' | 'TIMEOUT', message: string): SuiteError => ({
    code,
    message: `${message}${revertText(revert)}`,
    ...(unfinished ? { hint: `Check the files on ${job.serverName}, and the services that read them.` } : {}),
    retryable: false,
  });
  switch (outcome.reason) {
    case 'serverLocked':
      return refused(
        'serverLocked',
        `Another change holds the lock on ${job.serverName}: nothing was changed`,
        'Wait for it to finish, then apply again.',
      );
    case 'changedSincePlan':
      // An upgrade's job simulates it again before installing anything (monitor applet design §4.9).
      if (job.area === 'updates')
        return refused(
          'changedSincePlan',
          `The updates apt would install on ${job.serverName} changed since the plan: nothing was installed`,
          'Plan the updates again to see what apt would install now.',
        );
      // Nothing was written only when no revert had anything to put back.
      if (revert === null)
        return refused(
          'changedSincePlan',
          `A file changed on ${job.serverName} since these changes were made: nothing was written`,
          'Review the changes again to see the file as it is now.',
        );
      return revert === 'restored'
        ? {
            code: 'TOOL_FAILED',
            message: `A file changed on ${job.serverName} while these changes were written: the files written before it were restored`,
            hint: 'Review the changes again to see the files as they are now.',
            retryable: false,
          }
        : failed('TOOL_FAILED', `A file changed on ${job.serverName} while these changes were written`);
    case 'firewallReverted':
      // The rules are back as they were, unless the revert itself failed: then say that loudly.
      return {
        code: 'INVALID_INPUT',
        message:
          revert === null || revert === 'restored'
            ? `No new SSH connection reached ${job.serverName} after the firewall change, so its rules went back as they were`
            : `No new SSH connection reached ${job.serverName} after the firewall change${revertText(revert)}`,
        hint: unfinished
          ? `Check the firewall on ${job.serverName} from its provider’s console: ufw status numbered.`
          : 'Check that the rules let this machine connect (a port forward or a bastion, say), then apply again.',
        retryable: false,
        data: { reason: 'firewallReverted' },
      };
    case 'sshReverted':
      // As the firewall's: sshd's files are back as they were, unless the revert itself failed.
      return {
        code: 'INVALID_INPUT',
        message:
          revert === null || revert === 'restored'
            ? `No new SSH session logged in as every kept user on ${job.serverName} after the sshd change, so its files went back as they were`
            : `No new SSH session logged in as every kept user on ${job.serverName} after the sshd change${revertText(revert)}`,
        hint: unfinished
          ? `Check sshd on ${job.serverName} from its provider’s console: sshd -T, and the files in /etc/ssh/sshd_config.d.`
          : 'Check that this machine logs in as each user with a key the new settings accept, and that no AllowUsers, DenyUsers, AllowGroups or DenyGroups line in sshd’s settings keeps one out; then provision again.',
        retryable: false,
        data: { reason: 'sshReverted' },
      };
    case 'sshdOverridden':
      return {
        code: 'INVALID_INPUT',
        message: `sshd on ${job.serverName} wouldn’t use the settings written, so nothing was reloaded${revertText(revert)}`,
        hint: 'A Match block, or a file sshd reads before these, sets them otherwise: look at sshd -T -C user=<user> on the server.',
        retryable: false,
        data: { reason: 'sshdOverridden' },
      };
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
  if (outcome.result === 'timeout') return failed('TIMEOUT', 'The job ran past its time limit');
  if (outcome.result === 'failed')
    return failed(
      'TOOL_FAILED',
      `${outcome.failedStep ?? 'The job'} exited with code ${outcome.exitCode ?? 'unknown'}`,
    );
  if (outcome.result === 'cancelled' && unfinished) return failed('TOOL_FAILED', 'The job was cancelled');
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
  /** Names the job's Project environment in its notification. */
  store: Pick<AppStore, 'projects'>;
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
        body: withEnvironment(deps.store, what, job.projectId, job.environmentKey),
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
