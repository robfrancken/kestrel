import {
  CODE_TIMELINE_EXCERPT_BYTES,
  CodeTimelineDataSchema,
  type CodeRunEvent,
  type CodeWrite,
  type TimelineEvent,
} from '@suite/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createRunRecords, type RunRecord, type RunRecordStore } from '#core/applets/code/records';
import type { CodeRunParams } from '#core/applets/code/targets';
import { codeTimelineObserver } from '#core/applets/code/timeline';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore, ProjectRecordData } from '#core/store/types';
import { createTimelineService } from '#core/timeline/service';

// Amendment 4 (query-lens design §5.8): code runs in the Project timeline.

const WRITE: CodeWrite = {
  connection: 'sqlite',
  operation: 'delete',
  table: 'users',
  statements: 1,
  rows: 1,
};
const query = (timeMs: number): CodeRunEvent => ({
  type: 'query',
  sql: 'select * from users where id = ?',
  bindings: [1],
  timeMs,
  connection: 'sqlite',
});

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

let store: AppStore;
let records: RunRecordStore;
let projectId: string;
const logger = { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() };

beforeEach(() => {
  store = createMemoryStore();
  logger.warn.mockClear();
  const timeline = createTimelineService({ store, events: { broadcast: vi.fn() } as never, logger });
  records = createRunRecords({ logger });
  records.observe(codeTimelineObserver({ timeline, logger }));
  projectId = store.projects.insert({ rootPath: '/shop', data: projectData }).id;
});

let ids = 0;
function run(
  extra: Partial<RunRecord>,
  events: CodeRunEvent[] = [],
): { record: RunRecord; finish: () => void } {
  const record: RunRecord = {
    runId: `run_${++ids}`,
    params: { code: 'User::where("id", 1)->delete();' } as CodeRunParams,
    level: 'write',
    applyOf: null,
    scratchpad: null,
    scratchpadName: 'cleanup',
    context: { projectId, environmentKey: 'local' },
    protectedEnvironment: false,
    target: { label: 'shop · local (local /tmp)', identity: 'local:/tmp' },
    approvalId: null,
    lintRules: [],
    startedAt: Date.now(),
    finishedAt: null,
    durationMs: null,
    outcome: null,
    php: null,
    writes: null,
    previewHash: null,
    ...extra,
  };
  records.started(record);
  for (const event of events) records.event(record, event);
  return {
    record,
    finish: () => {
      Object.assign(record, {
        finishedAt: Date.now(),
        durationMs: 40,
        outcome: 'ok',
        php: '8.3.0',
        writes: [WRITE],
      });
      records.finished(record);
    },
  };
}

const entries = (): TimelineEvent[] => store.timeline.all(projectId, {}).reverse();

describe('the code run audit in the Project timeline', () => {
  it('records Dry runs, Applies and protected runs in a Project environment, nothing else', () => {
    run({ level: 'write' }).finish();
    run({ level: 'readOnly' }).finish();
    run({ level: 'dryRun', context: null }).finish();
    expect(entries()).toEqual([]);
    run({ level: 'dryRun' }).finish();
    run({ level: 'apply', applyOf: 'run_dry' }).finish();
    run({
      level: 'readOnly',
      context: { projectId, environmentKey: 'production' },
      protectedEnvironment: true,
    }).finish();
    expect(entries().map((entry) => [entry.environmentKey, entry.data.level, entry.outcome])).toEqual([
      ['local', 'dryRun', null],
      ['local', 'dryRun', 'ok'],
      ['local', 'apply', null],
      ['local', 'apply', 'ok'],
      ['production', 'readOnly', null],
      ['production', 'readOnly', 'ok'],
    ]);
  });

  it('writes an interrupted entry at the start and completes it with a second one at the finish', () => {
    const { record, finish } = run(
      {
        level: 'dryRun',
        approvalId: 'apr_1',
        lintRules: ['forceDelete'],
      },
      [query(1.5), { type: 'status', code: 'started', detail: '8.3.0' }, query(2)],
    );
    const [started] = entries();
    expect(started).toMatchObject({
      applet: 'code',
      kind: 'codeRun',
      outcome: null,
      summary: 'dryRun · cleanup',
      targetRef: record.runId,
      actor: { kind: 'user' },
    });
    expect(CodeTimelineDataSchema.parse(started?.data)).toEqual({
      runId: record.runId,
      level: 'dryRun',
      outcome: null,
      scratchpad: 'cleanup',
      target: 'shop · local (local /tmp)',
      approvalId: 'apr_1',
      durationMs: null,
      lintRules: ['forceDelete'],
      queries: null,
      writes: null,
      applyOf: null,
      php: null,
      codeSha256: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      codeExcerpt: 'User::where("id", 1)->delete();',
    });

    finish();
    const [, completed] = entries();
    expect(completed).toMatchObject({ outcome: 'ok', targetRef: record.runId });
    expect(CodeTimelineDataSchema.parse(completed?.data)).toMatchObject({
      outcome: 'ok',
      durationMs: 40,
      queries: { count: 2, totalMs: 3.5 },
      writes: [WRITE],
      php: '8.3.0',
    });
  });

  it('maps the run outcomes onto the timeline outcomes', () => {
    for (const outcome of ['exception', 'failed', 'cancelled', 'timeout'] as const) {
      const { record } = run({ level: 'dryRun' });
      Object.assign(record, { finishedAt: Date.now(), durationMs: 1, outcome });
      records.finished(record);
    }
    expect(
      entries()
        .filter((entry) => entry.outcome !== null)
        .map((entry) => entry.outcome),
    ).toEqual(['failed', 'failed', 'cancelled', 'failed']);
  });

  it('keeps an excerpt cut on a character boundary and the hash of the whole code', () => {
    const code = `a${'é'.repeat(CODE_TIMELINE_EXCERPT_BYTES)}`;
    run({ level: 'dryRun', params: { code } as CodeRunParams });
    const data = CodeTimelineDataSchema.parse(entries()[0]?.data);
    expect(data.codeExcerpt).toBe(`a${'é'.repeat(CODE_TIMELINE_EXCERPT_BYTES / 2 - 1)}`);
    expect(Buffer.byteLength(data.codeExcerpt)).toBe(CODE_TIMELINE_EXCERPT_BYTES - 1);
    expect(JSON.stringify(entries())).not.toContain(code);
  });

  it("goes with the Project, and a failed append never fails the run's observers", () => {
    run({ level: 'dryRun' }).finish();
    store.projects.remove(projectId);
    expect(store.timeline.all(projectId, {})).toEqual([]);
    expect(() => run({ level: 'dryRun' }).finish()).not.toThrow();
    expect(logger.warn).toHaveBeenCalledWith('Recording a code run on the timeline failed', {
      runId: expect.any(String) as string,
      code: 'NOT_FOUND',
    });
  });
});
