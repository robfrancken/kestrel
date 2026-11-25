import {
  CODE_APPLY_WINDOW_MS,
  CODE_HISTORY_LIMITS,
  suiteError,
  type CodeLintRule,
  type CodeRecordedLevel,
  type CodeRunEvent,
  type CodeRunLevel,
  type CodeRunOutcome,
  type CodeRunTarget,
  type CodeScratchpadRef,
  type CodeWrite,
  type EnvironmentTag,
  type RiskClass,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';

// The mock's run records (C6a's records.ts): what Apply, history and the timeline know about a run. Finished runs are
// kept CODE_HISTORY_LIMITS.memoryMs, the newest memoryRuns of them, so code.apply can rerun a dry run from its record
// (query-lens design §5.5), never from an editor.

export interface CodeRunParams {
  code: string;
  scratchpadId?: string | undefined;
  projectId?: string | undefined;
  environmentKey?: string | undefined;
  target?: CodeRunTarget | undefined;
  level?: CodeRunLevel | undefined;
  rollback?: boolean | undefined;
  sharedFileName?: string | undefined;
}

export interface RunRecord {
  runId: string;
  params: CodeRunParams;
  level: CodeRecordedLevel;
  applyOf: string | null;
  scratchpad: CodeScratchpadRef | null;
  scratchpadName: string;
  /** The Project environment, when the run is in one. */
  context: { projectId: string; environmentKey: string } | null;
  environment: { key: string; name: string; tag: EnvironmentTag } | null;
  protectedEnvironment: boolean;
  /** The label the approval showed, and what stays equal while the run's target does (null for a failed plan). */
  target: { label: string; identity: string | null };
  approvalId: string | null;
  lintRules: CodeLintRule[];
  /** The class an Apply of this run asks with: its dry run's preview is registered for it. */
  applyRiskClass: RiskClass;
  codeSha256: string;
  /** A Dry run's preview hash, or the one an Apply approved. */
  previewHash: string | null;
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  outcome: CodeRunOutcome | null;
  /** The process's exit status, once finished (2.83.0). */
  exitCode?: number | null;
  php: string | null;
  writes: CodeWrite[] | null;
  /** Every event the window got, in order. */
  events: CodeRunEvent[];
}

const recordStores = new WeakMap<MockState, Map<string, RunRecord>>();

function recordsOf(mock: MockState): Map<string, RunRecord> {
  let records = recordStores.get(mock);
  if (!records) {
    records = new Map();
    recordStores.set(mock, records);
  }
  return records;
}

/** Keeps a finished run for Apply; forgets runs older than the memory hour and beyond the newest memoryRuns. */
export function rememberRun(mock: MockState, record: RunRecord): void {
  const records = recordsOf(mock);
  const now = mock.now().getTime();
  records.set(record.runId, record);
  for (const [runId, kept] of records)
    if (now - (kept.finishedAt ?? now) > CODE_HISTORY_LIMITS.memoryMs) records.delete(runId);
  while (records.size > CODE_HISTORY_LIMITS.memoryRuns) {
    const oldest = records.keys().next().value;
    if (oldest === undefined) break;
    records.delete(oldest);
  }
}

/** The dry run code.apply may rerun, or the refusal C6a's apply gives (spec §5.5). */
export function appliableRun(mock: MockState, runId: string): RunRecord {
  const record = recordsOf(mock).get(runId);
  if (
    !record ||
    record.finishedAt === null ||
    mock.now().getTime() - record.finishedAt > CODE_APPLY_WINDOW_MS
  )
    throw suiteError('NOT_FOUND', `Run ${runId} not found`, { hint: 'Dry-run again.' });
  if (record.level !== 'dryRun')
    throw suiteError('INVALID_INPUT', `Run ${runId} wasn't a Dry run`, { hint: 'Apply only a Dry run.' });
  if (record.outcome !== 'ok')
    throw suiteError('INVALID_INPUT', `Run ${runId} didn't finish ok`, {
      hint: 'Fix the code and dry-run again.',
    });
  if (!record.writes?.length)
    throw suiteError('INVALID_INPUT', `Run ${runId} wrote nothing`, { hint: 'There is nothing to apply.' });
  return record;
}
