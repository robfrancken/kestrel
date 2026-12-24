import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync, inflateSync } from 'node:zlib';

import {
  CODE_HISTORY_LIMITS,
  type CodeRunEvent,
  type CodeRunSummary,
  type CodeScratchpadRef,
  type CodeValueNode,
  type CodeWrite,
} from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createCodeHistory, type CodeHistory } from '#core/applets/code/history';
import { createRunRecords, type RunRecord, type RunRecordStore } from '#core/applets/code/records';
import type { CoreServices } from '#core/services';
import { createSqliteStore } from '#core/store/sqlite';
import type { AppStore, ProjectRecordData } from '#core/store/types';
import { params, PROJECT_PLAN, setup, signal, W1 } from './fake-runs';

// Query-lens design §6.1: run history, fed by the run records as runs stream and finish. The store is SQLite, so the
// raw rows are what a later core reads.

const PEM = '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----';
const str = (value: string): CodeValueNode => ({
  type: 'string',
  value,
  length: value.length,
  truncated: false,
});
const WRITE: CodeWrite = { connection: 'mysql', operation: 'update', table: 'users', statements: 1, rows: 1 };

/** A run with values everywhere, and secrets among them. */
const EVENTS: CodeRunEvent[] = [
  { type: 'status', code: 'started', detail: '8.3.0' },
  { type: 'output', stream: 'stdout', text: `hello ${PEM}` },
  { type: 'dump', node: str('dumped') },
  {
    type: 'query',
    sql: 'update users set password = ? where id = ?',
    bindings: ['hunter2', 7],
    timeMs: 2.5,
    connection: 'mysql',
    driver: 'mysql',
    origin: { file: 'code://users', line: 2 },
  },
  { type: 'writes', items: [WRITE] },
  {
    type: 'exception',
    class: 'Illuminate\\Database\\QueryException',
    message: 'SQLSTATE[23000]: Duplicate entry for id 7',
    code: '23000',
    file: 'code://users',
    line: 3,
    trace: [{ file: 'code://users', line: 3, call: 'fn', vendor: false }],
    previous: [{ class: 'PDOException', message: 'Duplicate entry 7', file: null, line: null }],
    query: { sql: 'insert into users (id) values (?)', bindings: [7], connection: 'mysql', driver: 'mysql' },
  },
  {
    type: 'result',
    node: {
      type: 'array',
      count: 2,
      list: false,
      truncated: false,
      items: [
        { key: 'api_key', value: str('k-123') },
        { key: 'name', value: str('Ada') },
      ],
    },
  },
  { type: 'status', code: 'complete' },
];

const projectData: ProjectRecordData = {
  name: 'shop',
  color: null,
  environments: [
    { key: 'local', name: 'Local', tag: 'local' },
    { key: 'production', name: 'Production', tag: 'production' },
  ],
  detected: {
    laravel: true,
    phpConstraint: null,
    nodeEngines: null,
    gitRemote: null,
    defaultBranch: null,
    envDatabase: null,
  },
  lastGoodFile: null,
};

let dir: string;
let store: AppStore;
let clock: number;
let records: RunRecordStore;
let history: CodeHistory;
let ids = 0;
const warn = vi.fn();
const logger = { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() };

function start(): CodeHistory {
  const services = {
    store,
    logger,
    events: { broadcast: vi.fn(), toOrigin: vi.fn() },
  } as unknown as CoreServices;
  records = createRunRecords({ logger, now: () => clock });
  return createCodeHistory({ services, records, now: () => clock });
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'suite-history-'));
  store = createSqliteStore(path.join(dir, 'suite.db'));
  clock = Date.parse('2026-10-19T10:00:00.000Z');
  warn.mockClear();
  history = start();
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function personal(): CodeScratchpadRef {
  const pad = store.codeScratchpads.insert({
    name: 'users',
    code: '',
    projectId: null,
    environmentKey: null,
  });
  return { source: 'personal', scratchpadId: pad.id };
}

function project(): string {
  return store.projects.insert({ rootPath: '/shop', data: projectData }).id;
}

function record(extra: Partial<RunRecord> = {}): RunRecord {
  return {
    runId: `run_${++ids}`,
    params: { code: 'User::first()', level: 'write' },
    level: 'write',
    applyOf: null,
    scratchpad: null,
    scratchpadName: 'users',
    context: null,
    protectedEnvironment: false,
    target: { label: 'local /tmp', identity: null },
    approvalId: null,
    lintRules: [],
    startedAt: clock,
    finishedAt: null,
    durationMs: null,
    outcome: null,
    php: null,
    writes: null,
    rolledBack: false,
    protectionLost: false,
    previewHash: null,
    applied: false,
    ...extra,
  };
}

/** Streams `events` through the records and finishes the run; resolves once it is stored. */
async function run(extra: Partial<RunRecord>, events: CodeRunEvent[] = EVENTS): Promise<RunRecord> {
  const live = record(extra);
  records.started(live);
  for (const event of events) records.event(live, event);
  Object.assign(live, {
    finishedAt: clock,
    durationMs: 12,
    outcome: 'exception',
    php: '8.3.0',
    writes: [WRITE],
  } satisfies Partial<RunRecord>);
  records.finished(live);
  if (live.scratchpad) await history.list(live.scratchpad, undefined, 1);
  return live;
}

/** The stored row's events, inflated. */
function rawEvents(runId: string): CodeRunEvent[] {
  const row = store.codeRuns.get(runId);
  if (!row) throw new Error('not stored');
  return (JSON.parse(inflateSync(row.snapshot).toString('utf8')) as { events: CodeRunEvent[] }).events;
}

const types = (events: CodeRunEvent[]) => events.map((event) => event.type);
const afterTheHour = () => (clock += CODE_HISTORY_LIMITS.memoryMs + 1);

describe('code run history', () => {
  it('stores a production run without values by default, while the window got them all and this session keeps them', async () => {
    const projectId = project();
    const ref = personal();
    const live = structuredClone(EVENTS);
    const done = await run(
      {
        scratchpad: ref,
        context: { projectId, environmentKey: 'production' },
        protectedEnvironment: true,
        level: 'readOnly',
      },
      live,
    );
    // The live events are untouched.
    expect(live).toEqual(EVENTS);

    const raw = rawEvents(done.runId);
    expect(types(raw)).toEqual(['status', 'query', 'writes', 'exception', 'status']);
    expect(raw[1]).toMatchObject({
      sql: 'update users set password = ? where id = ?',
      bindings: [],
      timeMs: 2.5,
    });
    expect(raw[1]).toMatchObject({ origin: { file: 'code://users', line: 2 } });
    expect(raw[3]).toMatchObject({ message: '', previous: [{ message: '' }], query: { bindings: [] } });
    expect(JSON.stringify(raw)).not.toMatch(/hunter2|k-123|dumped|hello|Duplicate|PRIVATE/);
    expect(store.codeRuns.get(done.runId)?.code).toBe('User::first()');

    const summary = (await history.list(ref, undefined, 10)).runs[0] as CodeRunSummary;
    expect(summary).toEqual({
      runId: done.runId,
      startedAt: '2026-10-19T10:00:00.000Z',
      durationMs: 12,
      outcome: 'exception',
      level: 'readOnly',
      php: '8.3.0',
      projectId,
      environment: { key: 'production', name: 'Production', tag: 'production' },
      target: 'local /tmp',
      queries: { count: 1, totalMs: 2.5, truncated: false },
      writes: [WRITE],
      applyOf: null,
      valuesKept: false,
      codeSha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      exitCode: null,
    });

    // Within the hour: this session's copy, redacted, with its values.
    const held = await history.get(done.runId);
    expect(held.valuesKept).toBe(true);
    expect(types(held.events)).toEqual(types(EVENTS));
    expect(held.events[3]).toMatchObject({ bindings: ['[redacted]', 7] });
    expect(held.events[1]).toMatchObject({ text: 'hello [redacted]' });
    expect(held.events[6]).toMatchObject({
      node: { items: [{ value: { type: 'redacted', reason: 'key' } }, {}] },
    });

    // After it: the stored copy, without them.
    afterTheHour();
    const stored = await history.get(done.runId);
    expect(stored.valuesKept).toBe(false);
    expect(stored.events).toEqual(raw);
    expect(stored).toMatchObject({ code: 'User::first()', snapshotTruncated: false, level: 'readOnly' });
  });

  it.each([
    ['all', true, true],
    ['unprotected', false, true],
    ['unprotected', true, false],
    ['none', false, false],
  ] as const)('keepOutput %s, protected %s: values stored %s', async (policy, protectedEnvironment, kept) => {
    store.settings.set('code.history.keepOutput', policy);
    const done = await run({ scratchpad: personal(), protectedEnvironment });
    expect(types(rawEvents(done.runId)).includes('result')).toBe(kept);
    afterTheHour();
    expect((await history.get(done.runId)).valuesKept).toBe(kept);
  });

  it('redacts what it stores and what it serves from the store', async () => {
    const done = await run({ scratchpad: personal() });
    afterTheHour();
    const stored = await history.get(done.runId);
    expect(stored.valuesKept).toBe(true);
    expect(stored.events[3]).toMatchObject({ bindings: ['[redacted]', 7] });
    expect(stored.events[1]).toMatchObject({ text: 'hello [redacted]' });
    expect(stored.events[6]).toMatchObject({
      node: { items: [{ value: { type: 'redacted', reason: 'key' } }, {}] },
    });
    expect(JSON.stringify(rawEvents(done.runId))).not.toMatch(/hunter2|k-123|PRIVATE/);
  });

  it('keeps the newest maxRuns runs of a scratchpad and prunes against the total budget', async () => {
    const pruneTotal = vi.spyOn(store.codeRuns, 'pruneTotal');
    const ref = personal();
    const other = personal();
    await run({ scratchpad: other });
    const all: string[] = [];
    for (let i = 0; i < 51; i++) all.push((await run({ scratchpad: ref }, EVENTS.slice(0, 1))).runId);
    const listed: string[] = [];
    let next: string | null | undefined;
    do {
      const page = await history.list(ref, next ?? undefined, 20);
      listed.push(...page.runs.map((summary) => summary.runId));
      next = page.next;
    } while (next !== null);
    expect(listed).toEqual(all.slice(1).reverse());
    expect((await history.list(other, undefined, 20)).runs).toHaveLength(1);
    expect(pruneTotal).toHaveBeenCalledWith(CODE_HISTORY_LIMITS.totalBytes);
  });

  it("redacts a key over all of a run's output chunks, leaving another run's output alone", async () => {
    const ref = personal();
    const [a, b] = [record({ scratchpad: ref }), record({ scratchpad: ref })];
    const out = (text: string): CodeRunEvent => ({ type: 'output', stream: 'stdout', text });
    const [begin, body, end] = PEM.split('\n') as [string, string, string];
    records.started(a);
    records.started(b);
    records.event(a, out(`${begin}\n`));
    records.event(b, out(`${body}\n`));
    records.event(a, out(`${body}\n`));
    records.event(a, out(end));
    for (const live of [a, b]) {
      Object.assign(live, { finishedAt: clock, durationMs: 1, outcome: 'ok' } satisfies Partial<RunRecord>);
      records.finished(live);
    }
    await history.list(ref, undefined, 1);
    expect((await history.get(a.runId)).events).toEqual([
      out('[redacted]'),
      out('[redacted]'),
      out('[redacted]'),
    ]);
    expect((await history.get(b.runId)).events).toEqual([out(`${body}\n`)]);
  });

  it('stores nothing with maxRuns 0, and prunes at start-up after maxRuns is lowered', async () => {
    const ref = personal();
    for (let i = 0; i < 3; i++) await run({ scratchpad: ref });
    store.settings.set('code.history.maxRuns', 1);
    history = start();
    expect((await history.list(ref, undefined, 20)).runs).toHaveLength(1);
    store.settings.set('code.history.maxRuns', 0);
    const done = await run({ scratchpad: ref });
    expect(store.codeRuns.get(done.runId)).toBeNull();
    // The scratchpad's next run prunes what it had stored (§6.6).
    expect(store.codeRuns.list(ref, { limit: 20 }).runs).toEqual([]);
    // Still this session's within the hour.
    expect((await history.get(done.runId)).runId).toBe(done.runId);
  });

  // 2.83.0 (hunt 7, call 3): the exit status is kept with the stored run, for History and a restored tab.
  it('keeps the exit status with the stored run', async () => {
    const ref = personal();
    const done = await run({ scratchpad: ref, exitCode: 3 });
    expect(store.codeRuns.get(done.runId)?.summary.exitCode).toBe(3);
    expect((await history.list(ref, undefined, 1)).runs[0]?.exitCode).toBe(3);
    afterTheHour();
    expect((await history.get(done.runId)).exitCode).toBe(3);
  });

  it('keeps a run without a scratchpad in memory only', async () => {
    const done = await run({ scratchpad: null });
    expect(store.codeRuns.get(done.runId)).toBeNull();
    expect((await history.get(done.runId)).events).toHaveLength(EVENTS.length);
    afterTheHour();
    await expect(history.get(done.runId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('keeps the newest 50 runs in memory', async () => {
    const first = await run({ scratchpad: null });
    for (let i = 0; i < CODE_HISTORY_LIMITS.memoryRuns; i++) await run({ scratchpad: null }, []);
    await expect(history.get(first.runId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('removes a run and clears a scratchpad, in memory and in the store', async () => {
    const ref = personal();
    const a = await run({ scratchpad: ref });
    const b = await run({ scratchpad: ref });
    history.remove(a.runId);
    await expect(history.get(a.runId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(store.codeRuns.get(a.runId)).toBeNull();
    history.clear(ref);
    await expect(history.get(b.runId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await history.list(ref, undefined, 20)).runs).toEqual([]);
  });

  it('never stores a run whose scratchpad was cleared while it was being compressed', async () => {
    const ref = personal();
    const live = record({ scratchpad: ref });
    records.started(live);
    Object.assign(live, { finishedAt: clock, durationMs: 1, outcome: 'ok' });
    records.finished(live);
    history.clear(ref);
    expect((await history.list(ref, undefined, 20)).runs).toEqual([]);
    expect(store.codeRuns.get(live.runId)).toBeNull();
  });

  it("forgets a deleted scratchpad's runs and a removed Project's shared runs", async () => {
    const ref = personal();
    const mine = await run({ scratchpad: ref });
    store.codeScratchpads.remove((ref as { scratchpadId: string }).scratchpadId);
    history.forgetScratchpad(ref);
    await expect(history.get(mine.runId)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    const projectId = project();
    const shared = await run({
      scratchpad: { source: 'shared', projectId, fileName: 'report.php' },
      context: { projectId, environmentKey: 'local' },
    });
    expect(store.codeRuns.get(shared.runId)).not.toBeNull();
    store.projects.remove(projectId);
    expect(store.codeRuns.get(shared.runId)).toBeNull();
    await expect(history.get(shared.runId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('skips stored events that are no longer valid and logs only how many', async () => {
    const ref = personal();
    const done = await run({ scratchpad: ref }, EVENTS.slice(0, 1));
    const row = store.codeRuns.get(done.runId);
    if (!row) throw new Error('not stored');
    store.codeRuns.remove(done.runId);
    const events = [EVENTS[0], { type: 'nope', secret: 'hunter2' }];
    store.codeRuns.insert({
      ...row,
      snapshot: deflateSync(JSON.stringify({ events, snapshotTruncated: false })),
    });
    afterTheHour();
    expect((await history.get(done.runId)).events).toEqual([EVENTS[0]]);
    expect(warn).toHaveBeenCalledWith(expect.any(String), { runId: done.runId, skipped: 1 });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('hunter2');
  });

  it('refuses a malformed cursor', async () => {
    await expect(history.list(personal(), 'x', 10)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('code run history through the run manager', () => {
  it('stores a protected run without the values its window received', async () => {
    const t = setup({ plan: PROJECT_PLAN({ projectId: 'p1', environmentKey: 'production' }) });
    const services = { store: t.store, logger } as unknown as CoreServices;
    const runHistory = createCodeHistory({ services, records: t.runs.records });
    const pad = t.store.codeScratchpads.insert({
      name: 'users',
      code: '',
      projectId: null,
      environmentKey: null,
    });
    const ref: CodeScratchpadRef = { source: 'personal', scratchpadId: pad.id };
    const { runId } = await t.runs.start({ ...params, scratchpadId: pad.id }, W1, signal);
    const process = await t.nextProcess();
    for (const event of EVENTS) await process.emit(event);
    process.exit(0);
    await t.finished(runId);

    const received = t.eventsOf(runId) as CodeRunEvent[];
    expect(received).toContainEqual(EVENTS[6]);
    expect(received).toContainEqual(expect.objectContaining({ type: 'query', bindings: ['hunter2', 7] }));
    expect((await runHistory.list(ref, undefined, 10)).runs).toMatchObject([{ runId, valuesKept: false }]);
    const row = t.store.codeRuns.get(runId);
    const stored = JSON.stringify(JSON.parse(inflateSync(row?.snapshot ?? Buffer.alloc(0)).toString('utf8')));
    expect(stored).not.toMatch(/hunter2|k-123|dumped|hello|Duplicate/);
    expect(stored).toContain('update users set password = ? where id = ?');
  });
});

describe('code run history, unreadable rows', () => {
  it('answers INTERNAL for a stored run it cannot read, logging only the run id and the error kind', async () => {
    const ref = personal();
    const done = await run({ scratchpad: ref }, EVENTS.slice(0, 1));
    const row = store.codeRuns.get(done.runId);
    if (!row) throw new Error('not stored');
    afterTheHour();
    for (const snapshot of [Buffer.from('not deflated'), deflateSync('{"events":"hunter2"}')]) {
      store.codeRuns.remove(done.runId);
      store.codeRuns.insert({ ...row, snapshot });
      await expect(history.get(done.runId)).rejects.toMatchObject({ code: 'INTERNAL' });
    }
    expect(JSON.stringify(warn.mock.calls)).not.toContain('hunter2');
  });
});
