import { isSuiteError } from '@suite/contracts';

import type { ApprovalDecision, ApprovalRecorder } from '../runtime/protection';
import type { Logger } from '../services';
import type { TimelineService } from './service';

// The safety ladder's decisions on protected Project environments go to the Project's timeline (suite principles §4.4,
// §6): approved, blocked or cancelled, with the rung and where it came from. The protection only hands over
// protected decisions; one without a Project (a bare tag) has no timeline. Recording never fails the approval.

const SUMMARY_MAX = 500;

/** The summary's first line, at most SUMMARY_MAX characters; the class and target when that line is blank. */
function firstLine(decision: ApprovalDecision): string {
  const line = decision.request.summary.split(/\r?\n/)[0]?.trim() ?? '';
  const text = line === '' ? `${decision.request.riskClass}: ${decision.request.target}` : line;
  return text.length <= SUMMARY_MAX ? text : `${text.slice(0, SUMMARY_MAX - 1)}…`;
}

export function timelineApprovalRecorder(
  timeline: Pick<TimelineService, 'append'>,
  logger: Logger,
): ApprovalRecorder {
  return {
    record(decision) {
      const { projectId, environmentKey, request } = decision;
      if (!decision.protected || projectId === null) return;
      try {
        timeline.append({
          projectId,
          environmentKey,
          applet: request.applet,
          kind: 'approval',
          outcome: decision.outcome,
          summary: firstLine(decision),
          targetRef: decision.approvalId,
          actor: decision.actor,
          at: decision.at,
          rung: decision.rung,
          rungSource: decision.source,
          link: request.link ?? null,
          data: { riskClass: request.riskClass, target: request.target, team: decision.team },
        });
      } catch (error) {
        logger.warn('Recording an approval on the timeline failed', {
          approvalId: decision.approvalId,
          code: isSuiteError(error) ? error.code : undefined,
        });
      }
    },
  };
}
