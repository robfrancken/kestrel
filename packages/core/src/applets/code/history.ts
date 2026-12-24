import { promisify } from 'node:util';
import { deflate, inflate } from 'node:zlib';

import {
  CODE_HISTORY_LIMITS,
  CodeRunEventSchema,
  suiteError,
  type CodeRunEvent,
  type CodeRunRecord,
  type CodeRunSummary,
  type CodeScratchpadRef,
} from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { scratchpadKey } from '#core/store/types';
import type { RunRecord, RunRecords } from './records';
import { createRedactor, withoutValues } from './redact';
import { createSnapshotRecorder, type SnapshotRecorder } from './snapshot';
import { sha256Hex } from './text';

// Query-lens design §6.1: each scratchpad's run history. An observer of the run records: while a run streams, its
// redacted events go into a bounded snapshot; when it finishes, the snapshot with its values stays in memory for an
// hour (the newest CODE_HISTORY_LIMITS.memoryRuns runs), and a run of a scratchpad is stored compressed, with its values
// only as code.history.keepOutput allows, then pruned to code.history.maxRuns and the total budget. Deletes are real.
// History never reaches the logs: they carry run ids only.

export interface CodeHistory {
  /** Newest first; `before` and `next` are storage positions. */
  list(
    ref: CodeScratchpadRef,
    before: string | undefined,
    limit: number,
  ): Promise<{ runs: CodeRunSummary[]; next: string | null }>;
  /** This session's copy (redacted, values kept) within the hour, else the stored one; NOT_FOUND otherwise. */
  get(runId: string): Promise<CodeRunRecord>;
  remove(runId: string): void;
  clear(ref: CodeScratchpadRef): void;
  /** Drops the in-memory copies when a scratchpad is deleted (the store deletes its rows itself). */
  forgetScratchpad(ref: CodeScratchpadRef): void;
}

interface MemoryRun {
  run: CodeRunRecord;
  ref: CodeScratchpadRef | null;
  finishedAt: number;
}

interface PendingInsert {
  ref: CodeScratchpadRef;
  done: Promise<void>;
  cancelled: boolean;
}

interface StoredSnapshot {
  events: unknown[];
  snapshotTruncated: boolean;
}

/** A stored snapshot's shape; its events are checked one by one, so one bad event doesn't lose the run. */
const isStoredSnapshot = (value: unknown): value is StoredSnapshot =>
  typeof value === 'object' &&
  value !== null &&
  Array.isArray((value as Partial<StoredSnapshot>).events) &&
  typeof (value as Partial<StoredSnapshot>).snapshotTruncated === 'boolean';

const deflated = promisify(deflate);
const inflated = promisify(inflate);

const sameRef = (a: CodeScratchpadRef | null, b: CodeScratchpadRef): boolean =>
  a !== null && scratchpadKey(a) === scratchpadKey(b);

const errorName = (error: unknown): string => (error instanceof Error ? error.name : typeof error);

export function createCodeHistory(deps: {
  services: Pick<CoreServices, 'store' | 'logger'>;
  records: RunRecords;
  now?: () => number;
}): CodeHistory {
  const { store, logger } = deps.services;
  const now = deps.now ?? Date.now;
  /** Each running run's redactor and snapshot. */
  const recorders = new Map<
    string,
    { redact: ReturnType<typeof createRedactor>; snapshot: SnapshotRecorder }
  >();
  // Insertion order is finishing order: the first entry is the oldest.
  const memory = new Map<string, MemoryRun>();
  const pending = new Map<string, PendingInsert>();

  const prune = (): void => {
    const cutoff = now() - CODE_HISTORY_LIMITS.memoryMs;
    for (const [runId, entry] of memory) if (entry.finishedAt < cutoff) memory.delete(runId);
    for (const runId of memory.keys()) {
      if (memory.size <= CODE_HISTORY_LIMITS.memoryRuns) break;
      memory.delete(runId);
    }
  };

  const environmentOf = (record: RunRecord): CodeRunSummary['environment'] => {
    if (!record.context) return null;
    const { environmentKey } = record.context;
    const environment = store.projects
      .get(record.context.projectId)
      ?.data.environments.find((candidate) => candidate.key === environmentKey);
    return environment ? { key: environment.key, name: environment.name, tag: environment.tag } : null;
  };

  /** Whether a stored copy of this run keeps its values (code.history.keepOutput). */
  const keepsValues = (record: RunRecord): boolean => {
    const policy = store.settings.get()['code.history.keepOutput'];
    return policy === 'all' || (policy === 'unprotected' && !record.protectedEnvironment);
  };

  /** Prunes the scratchpad to code.history.maxRuns and the store to the total budget. */
  const pruneStore = (ref: CodeScratchpadRef): void => {
    const pruned =
      store.codeRuns.pruneScratchpads(store.settings.get()['code.history.maxRuns'], ref) +
      store.codeRuns.pruneTotal(CODE_HISTORY_LIMITS.totalBytes);
    if (pruned > 0) logger.debug('Pruned code run history', { pruned });
  };

  /** Compresses outside the store (its calls stay synchronous and short), then inserts and prunes. */
  async function persist(
    entry: PendingInsert,
    summary: CodeRunSummary,
    code: string,
    events: CodeRunEvent[],
    snapshotTruncated: boolean,
  ): Promise<void> {
    const snapshot = await deflated(JSON.stringify({ events, snapshotTruncated }));
    if (entry.cancelled) return;
    store.codeRuns.insert({ runId: summary.runId, scratchpad: entry.ref, summary, code, snapshot });
    pruneStore(entry.ref);
  }

  /** Stores a scratchpad's run; runs without a scratchpad live only in memory. */
  function save(record: RunRecord, run: CodeRunRecord): void {
    const ref = record.scratchpad;
    if (!ref) return;
    // With maxRuns 0 nothing more is stored, and the scratchpad's next run prunes what it had (§6.6).
    if (store.settings.get()['code.history.maxRuns'] === 0) return pruneStore(ref);
    const { code, events, snapshotTruncated, ...summary } = run;
    const kept = keepsValues(record);
    const entry: PendingInsert = { ref, done: Promise.resolve(), cancelled: false };
    entry.done = persist(
      entry,
      { ...summary, valuesKept: kept },
      code,
      kept ? events : withoutValues(events),
      snapshotTruncated,
    )
      .catch((error: unknown) => {
        // A scratchpad deleted, or a Project removed, while the run was finishing.
        logger.warn('Storing a code run failed', { runId: record.runId, error: errorName(error) });
      })
      .finally(() => pending.delete(record.runId));
    pending.set(record.runId, entry);
  }

  deps.records.observe({
    started(record) {
      recorders.set(record.runId, { redact: createRedactor(), snapshot: createSnapshotRecorder() });
    },
    event(record, event) {
      const recorder = recorders.get(record.runId);
      recorder?.snapshot.push(recorder.redact(event));
    },
    finished(record) {
      const recorder = recorders.get(record.runId);
      if (!recorder) return;
      recorders.delete(record.runId);
      const snapshot = recorder.snapshot.finish();
      const code = record.params.code;
      const run: CodeRunRecord = {
        runId: record.runId,
        startedAt: new Date(record.startedAt).toISOString(),
        durationMs: record.durationMs ?? 0,
        outcome: record.outcome ?? 'failed',
        level: record.level,
        php: record.php,
        projectId: record.context?.projectId ?? null,
        environment: environmentOf(record),
        target: record.target.label,
        queries: snapshot.queries,
        writes: record.writes,
        applyOf: record.applyOf,
        valuesKept: true,
        codeSha256: sha256Hex(code),
        exitCode: record.exitCode ?? null,
        code,
        events: snapshot.events,
        snapshotTruncated: snapshot.truncated,
      };
      memory.set(record.runId, { run, ref: record.scratchpad, finishedAt: record.finishedAt ?? now() });
      prune();
      save(record, run);
    },
  });

  // Lowering maxRuns prunes at start-up too (§6.6).
  store.codeRuns.pruneScratchpads(store.settings.get()['code.history.maxRuns']);

  const cancel = (match: (runId: string, entry: PendingInsert) => boolean): void => {
    for (const [runId, entry] of pending) if (match(runId, entry)) entry.cancelled = true;
  };
  const forget = (match: (runId: string, entry: MemoryRun) => boolean): void => {
    for (const [runId, entry] of memory) if (match(runId, entry)) memory.delete(runId);
  };

  return {
    async list(ref, before, limit) {
      // A run that has just finished is listed once it is stored.
      await Promise.all(
        [...pending.values()].filter((entry) => sameRef(entry.ref, ref)).map((entry) => entry.done),
      );
      const beforeSeq = before === undefined ? undefined : Number(before);
      if (beforeSeq !== undefined && !Number.isSafeInteger(beforeSeq))
        throw suiteError('INVALID_INPUT', 'The history cursor is malformed');
      const page = store.codeRuns.list(ref, { ...(beforeSeq === undefined ? {} : { beforeSeq }), limit });
      return {
        runs: page.runs.map((run) => run.summary),
        next: page.nextSeq === null ? null : String(page.nextSeq),
      };
    },

    async get(runId) {
      prune();
      const held = memory.get(runId);
      // A shared file's runs go with their Project.
      const gone = held?.ref?.source === 'shared' && !store.projects.get(held.ref.projectId);
      if (held && !gone) return held.run;
      const row = store.codeRuns.get(runId);
      if (!row) throw suiteError('NOT_FOUND', `No stored code run ${runId}`);
      let stored: StoredSnapshot;
      try {
        const parsed: unknown = JSON.parse((await inflated(row.snapshot)).toString('utf8'));
        if (!isStoredSnapshot(parsed)) throw new TypeError('Not a snapshot');
        stored = parsed;
      } catch (error) {
        logger.warn('A stored code run could not be read', { runId, error: errorName(error) });
        throw suiteError('INTERNAL', `The stored code run ${runId} could not be read`);
      }
      const events = stored.events.flatMap((event) => {
        const parsed = CodeRunEventSchema.safeParse(event);
        return parsed.success ? [parsed.data] : [];
      });
      if (events.length < stored.events.length)
        logger.warn('Skipped invalid events of a stored code run', {
          runId,
          skipped: stored.events.length - events.length,
        });
      return { ...row.summary, code: row.code, events, snapshotTruncated: stored.snapshotTruncated };
    },

    remove(runId) {
      cancel((id) => id === runId);
      memory.delete(runId);
      store.codeRuns.remove(runId);
    },

    clear(ref) {
      cancel((_id, entry) => sameRef(entry.ref, ref));
      forget((_id, entry) => sameRef(entry.ref, ref));
      store.codeRuns.clear(ref);
    },

    forgetScratchpad(ref) {
      cancel((_id, entry) => sameRef(entry.ref, ref));
      forget((_id, entry) => sameRef(entry.ref, ref));
    },
  };
}
