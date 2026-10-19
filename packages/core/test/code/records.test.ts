import { CODE_HISTORY_LIMITS, type CodeRunEvent } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createRunRecords, type RunRecord } from '#core/applets/code/records';
import { recordingLogger } from '../runtime/fakes';

// Query-lens design §6.1: the in-memory run records and their observers.

afterEach(() => {
  vi.useRealTimers();
});

const record = (runId: string, extra: Partial<RunRecord> = {}): RunRecord => ({
  runId,
  params: { code: '1', level: 'dryRun' },
  level: 'dryRun',
  applyOf: null,
  scratchpad: null,
  scratchpadName: 'scratchpad',
  context: null,
  protectedEnvironment: false,
  target: { label: 'local', identity: '["local","/tmp"]' },
  approvalId: null,
  lintRules: [],
  startedAt: Date.now(),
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
});

describe('run records', () => {
  it(`keeps the newest ${CODE_HISTORY_LIMITS.memoryRuns}`, () => {
    const records = createRunRecords({ logger: recordingLogger() });
    for (let i = 0; i <= CODE_HISTORY_LIMITS.memoryRuns; i++) records.started(record(`run_${i}`));
    expect(records.get('run_0')).toBeNull();
    expect(records.get('run_1')?.runId).toBe('run_1');
    expect(records.get(`run_${CODE_HISTORY_LIMITS.memoryRuns}`)).not.toBeNull();
  });

  it('forgets a run an hour after it finished, and keeps a running one', () => {
    vi.useFakeTimers({ now: new Date('2026-10-19T10:00:00Z') });
    const records = createRunRecords({ logger: recordingLogger() });
    const done = record('run_done');
    records.started(done);
    records.started(record('run_running'));
    done.finishedAt = Date.now();
    records.finished(done);
    vi.advanceTimersByTime(CODE_HISTORY_LIMITS.memoryMs);
    expect(records.get('run_done')).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(records.get('run_done')).toBeNull();
    expect(records.get('run_running')).not.toBeNull();
  });

  it('tells observers about the start, every event in order and the finish; a throwing one is logged and skipped', () => {
    const logger = recordingLogger();
    const records = createRunRecords({ logger });
    const seen: string[] = [];
    records.observe({
      started: () => {
        throw new Error('observer bug');
      },
      event: () => {
        throw new Error('observer bug');
      },
    });
    const stop = records.observe({
      started: (r) => seen.push(`started ${r.runId}`),
      event: (_r, e) => seen.push(e.type === 'status' ? `status ${e.code}` : e.type),
      finished: (r) => seen.push(`finished ${r.outcome}`),
    });
    const r = record('run_1');
    const events: CodeRunEvent[] = [
      { type: 'status', code: 'started', detail: '8.3.0' },
      { type: 'writes', items: [] },
      { type: 'status', code: 'complete' },
    ];
    records.started(r);
    for (const event of events) records.event(r, event);
    r.outcome = 'ok';
    records.finished(r);
    expect(seen).toEqual(['started run_1', 'status started', 'writes', 'status complete', 'finished ok']);
    expect(logger.lines.filter((line) => line.includes('A code run observer failed'))).toHaveLength(4);
    expect(logger.lines.join('\n')).not.toContain('observer bug');
    stop();
    records.started(record('run_2'));
    expect(seen.at(-1)).toBe('finished ok');
  });
});
