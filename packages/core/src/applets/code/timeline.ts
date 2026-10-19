import {
  CODE_TIMELINE_EXCERPT_BYTES,
  isSuiteError,
  type CodeRunOutcome,
  type CodeTimelineData,
  type TimelineOutcome,
} from '@suite/contracts';

import type { Logger } from '#core/services';
import type { TimelineService } from '#core/timeline/service';
import { summaryLine } from '#core/timeline/text';
import type { RunObserver, RunRecord } from './records';
import { cutUtf8, sha256Hex } from './text';

// Query-lens design §5.8 as replaced by amendment 4: the code applet's run audit is the Project timeline (suite
// principles §6). In a Project environment it records every run in a protected environment and every Dry run and
// Apply: an entry when the run starts (outcome null, so a crash leaves it interrupted) and, since the timeline only
// appends, a second entry with the same targetRef (the run id) when it finishes. Entries hold the code's hash and a
// short excerpt, never the full code, values or output. Recording never fails a run.

const OUTCOMES: Record<CodeRunOutcome, TimelineOutcome> = {
  ok: 'ok',
  exception: 'failed',
  failed: 'failed',
  cancelled: 'cancelled',
  timeout: 'failed',
};

const recorded = (record: RunRecord): record is RunRecord & { context: NonNullable<RunRecord['context']> } =>
  record.context !== null &&
  (record.protectedEnvironment || record.level === 'dryRun' || record.level === 'apply');

export function codeTimelineObserver(deps: {
  timeline: Pick<TimelineService, 'append'>;
  logger: Logger;
}): RunObserver {
  /** The query counts of each recorded run while it streams. */
  const queries = new Map<string, { count: number; totalMs: number }>();

  const data = (record: RunRecord, counts: { count: number; totalMs: number } | null): CodeTimelineData => {
    const code = record.params.code;
    return {
      runId: record.runId,
      level: record.level,
      outcome: counts ? record.outcome : null,
      scratchpad: record.scratchpadName,
      target: record.target.label,
      approvalId: record.approvalId,
      durationMs: counts ? record.durationMs : null,
      lintRules: record.lintRules,
      queries: counts,
      writes: counts ? record.writes : null,
      applyOf: record.applyOf,
      php: counts ? record.php : null,
      codeSha256: sha256Hex(code),
      codeExcerpt: cutUtf8(code, CODE_TIMELINE_EXCERPT_BYTES),
    };
  };

  const append = (
    record: RunRecord & { context: NonNullable<RunRecord['context']> },
    finished: boolean,
  ): void => {
    const counts = finished ? (queries.get(record.runId) ?? { count: 0, totalMs: 0 }) : null;
    try {
      deps.timeline.append({
        projectId: record.context.projectId,
        environmentKey: record.context.environmentKey,
        applet: 'code',
        kind: 'codeRun',
        outcome: counts && record.outcome ? OUTCOMES[record.outcome] : null,
        summary: summaryLine(`${record.level} · ${record.scratchpadName}`),
        targetRef: record.runId,
        actor: { kind: 'user' },
        rung: null,
        rungSource: null,
        link: null,
        data: { ...data(record, counts) },
      });
    } catch (error) {
      deps.logger.warn('Recording a code run on the timeline failed', {
        runId: record.runId,
        code: isSuiteError(error) ? error.code : undefined,
      });
    }
  };

  return {
    started(record) {
      if (!recorded(record)) return;
      queries.set(record.runId, { count: 0, totalMs: 0 });
      append(record, false);
    },
    event(record, event) {
      const counts = queries.get(record.runId);
      if (!counts || event.type !== 'query') return;
      counts.count++;
      counts.totalMs += event.timeMs;
    },
    finished(record) {
      if (!queries.has(record.runId) || !recorded(record)) return;
      append(record, true);
      queries.delete(record.runId);
    },
  };
}
