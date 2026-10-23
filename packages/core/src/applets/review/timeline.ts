import {
  repoSlug,
  stepCounts,
  type ReviewSession,
  type ReviewSignOffData,
  type ReviewSubmission,
} from '@suite/contracts';

import type { TimelineInput } from '#core/timeline/service';
import { isCarried, shortSha, tally, VERDICT_TEXT } from './markdown';

// Review design §3.6: a sign-off of a session started with a Project lands on that Project's timeline as
// `reviewSignOff`: `ok` when every part was posted, `failed` when it stopped part way (Retry the rest records again).

/** The timeline event for a sign-off of a session that has a Project. */
export function signOffEvent(
  session: ReviewSession & { projectId: string },
  submission: ReviewSubmission,
): TimelineInput {
  const counts = stepCounts(session.steps);
  const targetRef = `${repoSlug(session.repository)}#${session.number}@${shortSha(submission.sha)}`;
  const data: ReviewSignOffData = {
    repository: session.repository,
    number: session.number,
    sha: submission.sha,
    verdict: submission.verdict,
    passed: counts.pass,
    failed: counts.fail,
    blocked: counts.blocked,
    na: counts.na,
    checkName: session.checklist.check,
    reviewUrl: submission.review?.url ?? null,
    // Review Phase 2 plan §3.2: the base it was signed off against, and how many results Update carried.
    baseRef: session.baseRef,
    carried: session.steps.filter(isCarried).length,
  };
  return {
    projectId: session.projectId,
    environmentKey: session.environmentKey,
    applet: 'review',
    kind: 'reviewSignOff',
    outcome: submission.state === 'posted' ? 'ok' : 'failed',
    summary: `${VERDICT_TEXT[submission.verdict]} ${targetRef} · ${tally(counts)}`,
    targetRef,
    rung: null,
    rungSource: null,
    link: null,
    data: { ...data },
  };
}
