import {
  CODE_SECRET_KEY_PATTERN,
  suiteError,
  type CodeEntry,
  type CodeRunEvent,
  type CodeRunRecord,
  type CodeRunSummary,
  type CodeScratchpadRef,
  type CodeValueNode,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import type { RunRecord } from './apply';

// Run history in the mock (query-lens design §6.1; C7 plan, Task 4): every finished run of a scratchpad, newest
// first, at most code.history.maxRuns per scratchpad, redacted as C6b redacts it and without values per
// code.history.keepOutput. In memory per mock instance: a reload re-seeds it from the scenario. Unlike the core there
// is no separate in-memory hour, no snapshot budget (canned runs are small) and no redaction of bindings by column.

interface StoredRun {
  seq: number;
  ref: CodeScratchpadRef;
  record: CodeRunRecord;
}

interface History {
  seq: number;
  runs: StoredRun[];
  /** The paths code.exportMarkdown wrote, oldest first. */
  exports: string[];
}

/** How many Markdown exports stay in the pretend file system, for browser tests. */
const KEPT_EXPORTS = 10;

const histories = new WeakMap<MockState, History>();

function historyOf(mock: MockState): History {
  let history = histories.get(mock);
  if (!history) {
    history = { seq: 0, runs: [], exports: [] };
    histories.set(mock, history);
  }
  return history;
}

const sameRef = (a: CodeScratchpadRef, b: CodeScratchpadRef): boolean =>
  a.source === 'personal'
    ? b.source === 'personal' && a.scratchpadId === b.scratchpadId
    : b.source === 'shared' && a.projectId === b.projectId && a.fileName === b.fileName;

/** The kept runs; a shared scratchpad's runs go with its Project (its id is never reused). */
function liveRuns(mock: MockState): StoredRun[] {
  const history = historyOf(mock);
  history.runs = history.runs.filter(
    ({ ref }) => ref.source === 'personal' || mock.projectRecords.has(ref.projectId),
  );
  return history.runs;
}

/** A PEM private key, or the rest of the text after an unterminated one (as @suite/ssh's redactor). */
const PEM = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g;
const hasPem = (text: string): boolean => new RegExp(PEM.source).test(text);
const redacted = (reason: 'key' | 'hidden' | 'pattern'): CodeValueNode => ({ type: 'redacted', reason });
const secretKey = (key: string | number): boolean =>
  typeof key === 'string' && CODE_SECRET_KEY_PATTERN.test(key);

function redactEntries(entries: CodeEntry[], hidden: readonly string[] = []): CodeEntry[] {
  return entries.map(({ key, value }) => ({
    key,
    value: hidden.includes(String(key))
      ? redacted('hidden')
      : secretKey(key)
        ? redacted('key')
        : redactNode(value),
  }));
}

/** §6.1: secret-looking keys, the attributes Laravel hides, and PEM private keys. */
function redactNode(node: CodeValueNode): CodeValueNode {
  switch (node.type) {
    case 'string':
      return hasPem(node.value) ? redacted('pattern') : node;
    case 'array':
    case 'collection':
      return { ...node, items: redactEntries(node.items) };
    case 'object':
      return {
        ...node,
        properties: node.properties.map((p) => ({
          ...p,
          value: secretKey(p.name) ? redacted('key') : redactNode(p.value),
        })),
      };
    case 'model':
      return {
        ...node,
        attributes: redactEntries(node.attributes, node.hidden),
        relations: redactEntries(node.relations),
      };
    default:
      return node;
  }
}

function redactEvent(event: CodeRunEvent): CodeRunEvent {
  switch (event.type) {
    case 'dump':
    case 'result':
      return { ...event, node: redactNode(event.node) };
    case 'output':
      return { ...event, text: event.text.replace(PEM, '[redacted]') };
    case 'exception':
      return { ...event, message: event.message.replace(PEM, '[redacted]') };
    default:
      return event;
  }
}

/** A stored run without values: no results, dumps, output, bindings or exception messages (§6.1 "Kept values"). */
function withoutValues(events: readonly CodeRunEvent[]): CodeRunEvent[] {
  return events.flatMap((event): CodeRunEvent[] => {
    switch (event.type) {
      case 'result':
      case 'dump':
      case 'output':
        return [];
      case 'query':
        return [{ ...event, bindings: [] }];
      case 'exception':
        return [
          {
            ...event,
            message: '',
            previous: event.previous.map((p) => ({ ...p, message: '' })),
            ...(event.query ? { query: { ...event.query, bindings: [] } } : {}),
          },
        ];
      default:
        return [event];
    }
  });
}

export function queryCounts(events: readonly CodeRunEvent[]): CodeRunSummary['queries'] {
  const queries = events.flatMap((e) => (e.type === 'query' ? [e] : []));
  return {
    count: queries.length,
    totalMs: queries.reduce((sum, q) => sum + q.timeMs, 0),
    truncated: events.some((e) => e.type === 'status' && e.code === 'truncated' && e.detail === 'queries'),
  };
}

/** Whether code.history.keepOutput keeps a run's values. */
function keepsValues(mock: MockState, protectedEnvironment: boolean): boolean {
  const keep = mock.settings['code.history.keepOutput'];
  return keep === 'all' || (keep === 'unprotected' && !protectedEnvironment);
}

/** The stored copy of a finished run: redacted, and without values when keepOutput says so. */
export function storedRecord(mock: MockState, run: RunRecord): CodeRunRecord {
  const valuesKept = keepsValues(mock, run.protectedEnvironment);
  const events = structuredClone(run.events).map(redactEvent);
  return {
    runId: run.runId,
    startedAt: new Date(run.startedAt).toISOString(),
    durationMs: run.durationMs ?? 0,
    outcome: run.outcome ?? 'failed',
    level: run.level,
    php: run.php,
    projectId: run.params.projectId ?? null,
    environment: run.environment,
    target: run.target.label,
    queries: queryCounts(run.events),
    writes: run.writes,
    applyOf: run.applyOf,
    valuesKept,
    codeSha256: run.codeSha256,
    ...(run.exitCode === undefined ? {} : { exitCode: run.exitCode }),
    code: run.params.code,
    events: valuesKept ? events : withoutValues(events),
    snapshotTruncated: false,
  };
}

/** Adds a run to its scratchpad's history and prunes that scratchpad to code.history.maxRuns. */
export function keepRun(mock: MockState, ref: CodeScratchpadRef, record: CodeRunRecord): void {
  const maxRuns = mock.settings['code.history.maxRuns'];
  const history = historyOf(mock);
  history.runs.push({ seq: ++history.seq, ref, record });
  const mine = history.runs.filter((run) => sameRef(run.ref, ref));
  const gone = new Set(mine.slice(0, Math.max(0, mine.length - maxRuns)));
  history.runs = history.runs.filter((run) => !gone.has(run));
}

/** Records a finished run of a scratchpad; runs without one aren't kept, nor any while maxRuns is 0. */
export function recordHistory(mock: MockState, run: RunRecord): void {
  if (run.scratchpad === null || run.outcome === null || mock.settings['code.history.maxRuns'] === 0) return;
  keepRun(mock, run.scratchpad, storedRecord(mock, run));
}

function summaryOf(record: CodeRunRecord): CodeRunSummary {
  const summary: Partial<CodeRunRecord> = structuredClone(record);
  delete summary.code;
  delete summary.events;
  delete summary.snapshotTruncated;
  return summary as CodeRunSummary;
}

/** Newest first; `before` is the previous page's `next`: the seq of its last run. */
export function listHistory(
  mock: MockState,
  ref: CodeScratchpadRef,
  before: string | undefined,
  limit: number,
): { runs: CodeRunSummary[]; next: string | null } {
  if (before !== undefined && !/^[1-9]\d{0,15}$/.test(before))
    throw suiteError('INVALID_INPUT', 'The history cursor is malformed');
  const runs = liveRuns(mock)
    .filter((run) => sameRef(run.ref, ref) && (before === undefined || run.seq < Number(before)))
    .reverse();
  const page = runs.slice(0, limit);
  const last = page.at(-1);
  return {
    runs: page.map((run) => summaryOf(run.record)),
    next: runs.length > limit && last ? String(last.seq) : null,
  };
}

function storedRun(mock: MockState, runId: string): StoredRun {
  const found = liveRuns(mock).find((run) => run.record.runId === runId);
  if (!found) throw suiteError('NOT_FOUND', `Run ${runId} not found in history`);
  return found;
}

export function getHistory(mock: MockState, runId: string): CodeRunRecord {
  return structuredClone(storedRun(mock, runId).record);
}

export function removeHistory(mock: MockState, runId: string): void {
  const found = storedRun(mock, runId);
  const history = historyOf(mock);
  history.runs = history.runs.filter((run) => run !== found);
}

export function clearHistory(mock: MockState, ref: CodeScratchpadRef): void {
  const history = historyOf(mock);
  history.runs = history.runs.filter((run) => !sameRef(run.ref, ref));
}

/** Deleting a personal scratchpad deletes its history (§6.1). */
export function forgetScratchpad(mock: MockState, scratchpadId: string): void {
  clearHistory(mock, { source: 'personal', scratchpadId });
}

/**
 * code.exportMarkdown into the mock's pretend file system. The params schema already refused relative paths, other
 * extensions and oversized text; the mock has no folders, so a path in a folder named `missing` stands for a folder
 * that doesn't exist. Only the newest KEPT_EXPORTS exports stay.
 */
export function exportMarkdown(mock: MockState, path: string, markdown: string): void {
  if (/[\\/]missing[\\/][^\\/]*$/.test(path))
    throw suiteError('IO_ERROR', `The folder of ${path} doesn't exist`, {
      hint: 'Choose a folder that exists.',
    });
  const history = historyOf(mock);
  mock.files.set(path, markdown);
  history.exports = [...history.exports.filter((p) => p !== path), path];
  while (history.exports.length > KEPT_EXPORTS) mock.files.delete(history.exports.shift()!);
}
