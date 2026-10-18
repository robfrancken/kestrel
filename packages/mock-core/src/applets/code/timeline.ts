import {
  CODE_TIMELINE_EXCERPT_BYTES,
  type CodeRunOutcome,
  type CodeTimelineData,
  type TimelineOutcome,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { appendTimeline, type TimelineInput } from '#mock-core/runtime/timeline';
import type { RunRecord } from './apply';
import { queryCounts } from './history';

// The code applet's run audit in the Project timeline (query-lens amendment 4; C6b plan, Task 6): every run in a
// protected environment, and every Dry run and Apply, of a Project environment. The timeline only appends, so a run
// appends an entry when it starts (outcome null: "interrupted" if nothing follows) and another with the same
// targetRef when it finishes. Never the full code, values or output.

const recorded = (run: RunRecord): run is RunRecord & { context: NonNullable<RunRecord['context']> } =>
  run.context !== null && (run.protectedEnvironment || run.level === 'dryRun' || run.level === 'apply');

/** The first CODE_TIMELINE_EXCERPT_BYTES of UTF-8, cut on a character boundary. */
export function codeExcerpt(code: string): string {
  const encoder = new TextEncoder();
  let bytes = 0;
  let excerpt = '';
  for (const char of code) {
    bytes += encoder.encode(char).length;
    if (bytes > CODE_TIMELINE_EXCERPT_BYTES) break;
    excerpt += char;
  }
  return excerpt;
}

const TIMELINE_OUTCOMES: Record<CodeRunOutcome, TimelineOutcome> = {
  ok: 'ok',
  cancelled: 'cancelled',
  exception: 'failed',
  failed: 'failed',
  timeout: 'failed',
};

/** A run's entry data: unfinished while its outcome is null. */
function timelineData(run: RunRecord): CodeTimelineData {
  const { count, totalMs } = queryCounts(run.events);
  return {
    runId: run.runId,
    level: run.level,
    outcome: run.outcome,
    scratchpad: run.scratchpadName,
    target: run.target.label,
    approvalId: run.approvalId,
    durationMs: run.durationMs,
    lintRules: run.lintRules,
    queries: run.outcome === null ? null : { count, totalMs },
    writes: run.writes,
    applyOf: run.applyOf,
    php: run.php,
    codeSha256: run.codeSha256,
    codeExcerpt: codeExcerpt(run.params.code),
  };
}

/** The run's entry as it stands; null for a run the timeline doesn't record. */
export function timelineEntry(run: RunRecord): TimelineInput | null {
  if (!recorded(run)) return null;
  return {
    projectId: run.context.projectId,
    environmentKey: run.context.environmentKey,
    applet: 'code',
    kind: 'codeRun',
    outcome: run.outcome === null ? null : TIMELINE_OUTCOMES[run.outcome],
    summary: `${run.level} · ${run.scratchpadName}`,
    targetRef: run.runId,
    rung: null,
    rungSource: null,
    link: null,
    data: { ...timelineData(run) },
  };
}

/** Appends the run's entry: called when it starts and again when it finishes. */
export function recordTimeline(mock: MockState, run: RunRecord): void {
  const entry = timelineEntry(run);
  if (!entry) return;
  try {
    appendTimeline(mock, entry);
  } catch {
    // As the approval recorder: recording never fails a run (the Project may have gone meanwhile).
  }
}
