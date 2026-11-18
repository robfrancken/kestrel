import { isSuiteError, type BranchPlan, type BranchRunOutcome } from '@suite/contracts';

import type { RuntimeInternals } from '#core/runtime/internals';
import type { Logger } from '#core/services';
import { summaryLine } from '#core/timeline/text';
import type { BranchJob } from './job';

// Local sites design §9.1 item 8: a branch run on the Project's timeline (`branchRun`, an entry when it starts and
// one when it ends) and a notification when it ends, naming the step that failed. Neither holds a value from .env, a
// command's output or a secret; recording never fails a run.

export const VERB: Readonly<Record<BranchJob['kind'], string>> = {
  create: 'Run branch',
  resetDatabase: 'Reset the database of',
  remove: 'Remove the branch site',
  update: 'Update the branch site',
};

export interface RunReport {
  runId: string;
  job: BranchJob;
  plan: BranchPlan;
}

const errorCode = (error: unknown) => (isSuiteError(error) ? error.code : undefined);

export function branchReports(deps: {
  internals: Pick<RuntimeInternals, 'timeline' | 'notifications'>;
  logger: Logger;
}) {
  const { internals, logger } = deps;
  const environmentOf = (job: BranchJob) =>
    'environmentKey' in job.context ? job.context.environmentKey : null;

  return {
    /** A timeline entry: outcome null when the run starts. */
    timeline(run: RunReport, outcome: BranchRunOutcome | null, step: string | null): void {
      const { job, plan } = run;
      const environmentKey = environmentOf(job);
      if (job.projectId === null || environmentKey === null) return;
      try {
        internals.timeline.append({
          projectId: job.projectId,
          environmentKey,
          applet: 'sites',
          kind: 'branchRun',
          outcome,
          summary: summaryLine(`${VERB[job.kind]} ${plan.site.name}`),
          targetRef: run.runId,
          rung: null,
          rungSource: null,
          link: null,
          data: { runId: run.runId, kind: job.kind, branch: plan.site.name, ref: plan.head.ref, step },
        });
      } catch (error) {
        logger.warn('Recording a branch run on the timeline failed', { code: errorCode(error) });
      }
    },

    notify(run: RunReport, outcome: BranchRunOutcome, step: string | undefined): void {
      const { job, plan } = run;
      const what = `${VERB[job.kind]} ${plan.site.name}`;
      try {
        internals.notifications.post({
          applet: 'sites',
          level: outcome === 'ok' ? 'success' : outcome === 'failed' ? 'error' : 'info',
          title: summaryLine(
            outcome === 'ok'
              ? `${what}: done`
              : outcome === 'failed'
                ? `${what} failed at ${step}`
                : `${what} was cancelled`,
          ),
          body: outcome === 'failed' ? 'Its run log has the output of the step that failed.' : '',
          link: null,
          projectId: job.projectId,
          environmentKey: environmentOf(job),
        });
      } catch (error) {
        logger.warn('Posting a branch run notification failed', { code: errorCode(error) });
      }
    },
  };
}
