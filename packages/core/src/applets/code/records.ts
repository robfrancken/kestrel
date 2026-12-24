import {
  CODE_HISTORY_LIMITS,
  type CodeLintRule,
  type CodeRecordedLevel,
  type CodeRunEvent,
  type CodeRunOutcome,
  type CodeScratchpadRef,
  type CodeWrite,
} from '@suite/contracts';

import type { Logger } from '#core/services';
import type { CodeRunParams } from './targets';

// Query-lens design §6.1: the core's in-memory record of each run, the newest CODE_HISTORY_LIMITS.memoryRuns kept
// CODE_HISTORY_LIMITS.memoryMs after they finish. Apply reads its dry run from here (§5.5); observers (run history,
// the timeline) see every run start, stream and finish.

export interface RunRecord {
  runId: string;
  params: CodeRunParams;
  level: CodeRecordedLevel;
  applyOf: string | null;
  scratchpad: CodeScratchpadRef | null;
  scratchpadName: string;
  context: { projectId: string; environmentKey: string } | null;
  protectedEnvironment: boolean;
  target: { label: string; identity: string | null };
  approvalId: string | null;
  lintRules: CodeLintRule[];
  startedAt: number;
  finishedAt: number | null;
  durationMs: number | null;
  outcome: CodeRunOutcome | null;
  /** The process's exit status once the run finished (2.83.0): null when it was stopped or never ran. */
  exitCode?: number | null;
  php: string | null;
  writes: CodeWrite[] | null;
  /** The loader reported rolledBack: the run's transactions were rolled back. */
  rolledBack: boolean;
  /** The loader reported protectionLost: a transaction ended under the run, so its writes may have committed. */
  protectionLost: boolean;
  previewHash: string | null;
  /** A Dry run's Apply is waiting for approval or has started: a Dry run applies once. */
  applied: boolean;
}

/** A run whose writes were all rolled back (§5.5): only such a Dry run registers a preview or can be applied. */
export function rolledBackCleanly(record: RunRecord): boolean {
  return record.rolledBack && !record.protectionLost;
}

export interface RunObserver {
  started?(record: RunRecord): void;
  /** Every event the window gets, in order, before it is sent. */
  event?(record: RunRecord, event: CodeRunEvent): void;
  /** After outcome, writes and previewHash are set. */
  finished?(record: RunRecord): void;
}

export interface RunRecords {
  get(runId: string): RunRecord | null;
  /** A throwing observer is logged and never stops a run. Returns the unsubscribe. */
  observe(observer: RunObserver): () => void;
}

/** The run manager's side: it adds records and reports what happens to them. */
export interface RunRecordStore extends RunRecords {
  started(record: RunRecord): void;
  event(record: RunRecord, event: CodeRunEvent): void;
  finished(record: RunRecord): void;
}

/** Which scratchpad a run's history belongs to: a personal one by id, a shared file by Project and name. */
export function scratchpadRef(params: CodeRunParams): CodeScratchpadRef | null {
  if (params.scratchpadId !== undefined) return { source: 'personal', scratchpadId: params.scratchpadId };
  if (params.sharedFileName !== undefined && params.projectId !== undefined)
    return { source: 'shared', projectId: params.projectId, fileName: params.sharedFileName };
  return null;
}

export function createRunRecords(deps: { logger: Logger; now?: () => number }): RunRecordStore {
  const now = deps.now ?? Date.now;
  const records = new Map<string, RunRecord>();
  const observers = new Set<RunObserver>();

  const prune = (): void => {
    const cutoff = now() - CODE_HISTORY_LIMITS.memoryMs;
    for (const [runId, record] of records)
      if (record.finishedAt !== null && record.finishedAt < cutoff) records.delete(runId);
    // Maps keep insertion order: the first key is the oldest.
    for (const runId of records.keys()) {
      if (records.size <= CODE_HISTORY_LIMITS.memoryRuns) break;
      records.delete(runId);
    }
  };

  const notify = (record: RunRecord, call: (observer: RunObserver) => void): void => {
    for (const observer of observers)
      try {
        call(observer);
      } catch (error) {
        deps.logger.warn('A code run observer failed', {
          runId: record.runId,
          error: error instanceof Error ? error.name : typeof error,
        });
      }
  };

  return {
    get(runId) {
      prune();
      return records.get(runId) ?? null;
    },
    observe(observer) {
      observers.add(observer);
      return () => observers.delete(observer);
    },
    started(record) {
      records.set(record.runId, record);
      prune();
      notify(record, (observer) => observer.started?.(record));
    },
    event(record, event) {
      notify(record, (observer) => observer.event?.(record, event));
    },
    finished(record) {
      notify(record, (observer) => observer.finished?.(record));
    },
  };
}
