import { describe, expect, it } from 'vitest';

import {
  CODE_HISTORY_LIMITS,
  CODE_MARKDOWN_MAX_BYTES,
  CODE_SNAPSHOT_LIMITS,
  CODE_TIMELINE_EXCERPT_BYTES,
  CodeMarkdownPathSchema,
  CodeMarkdownTextSchema,
  CodeRunRecordSchema,
  CodeRunSummarySchema,
  CodeTimelineDataSchema,
  TimelineEventSchema,
  type CodeRunSummary,
  type CodeTimelineData,
} from '#contracts/index';

// Query-lens design §6.1, §6.3 and amendments 4–5: run history, Markdown export and the timeline's data.
const sha = 'a'.repeat(64);

const summary: CodeRunSummary = {
  runId: 'run_1',
  startedAt: '2026-10-18T09:00:00.000Z',
  durationMs: 120,
  outcome: 'ok',
  level: 'dryRun',
  php: '8.3.12',
  projectId: 'p1',
  environment: { key: 'production', name: 'Production', tag: 'production' },
  target: 'shop · Production (server web-1:/app)',
  queries: { count: 3, totalMs: 4.5, truncated: false },
  writes: [{ connection: 'mysql', operation: 'update', table: 'orders', statements: 1, rows: 3 }],
  applyOf: null,
  valuesKept: false,
  codeSha256: sha,
};

describe('limits', () => {
  it('are the numbers of §6.1 and §6.3', () => {
    expect(CODE_SNAPSHOT_LIMITS).toEqual({
      bytes: 1_048_576,
      querySqlBytes: 4096,
      dumpBytes: 262_144,
      outputBytes: 65_536,
    });
    expect(CODE_HISTORY_LIMITS).toEqual({ totalBytes: 268_435_456, memoryRuns: 50, memoryMs: 3_600_000 });
    expect(CODE_MARKDOWN_MAX_BYTES).toBe(5_242_880);
    expect(CODE_TIMELINE_EXCERPT_BYTES).toBe(2048);
  });
});

describe('CodeRunSummarySchema', () => {
  it('parses a summary, and a run outside a Project that kept its values', () => {
    expect(CodeRunSummarySchema.parse(summary)).toEqual(summary);
    const global = {
      ...summary,
      level: 'write',
      projectId: null,
      environment: null,
      php: null,
      writes: null,
      valuesKept: true,
    };
    expect(CodeRunSummarySchema.parse(global)).toEqual(global);
    const apply = { ...summary, level: 'apply', applyOf: 'run_0' };
    expect(CodeRunSummarySchema.parse(apply)).toEqual(apply);
  });

  it("keeps a stored run's exit status (2.83.0), and a summary without one from an older core", () => {
    expect(CodeRunSummarySchema.parse({ ...summary, exitCode: 3 })).toEqual({ ...summary, exitCode: 3 });
    expect(CodeRunSummarySchema.parse({ ...summary, exitCode: null })).toEqual({
      ...summary,
      exitCode: null,
    });
    expect(CodeRunSummarySchema.safeParse({ ...summary, exitCode: 1.5 }).success).toBe(false);
  });

  it('rejects a hash that is not 64 hex characters, an unknown level and a negative duration', () => {
    for (const bad of [
      { codeSha256: 'a'.repeat(63) },
      { codeSha256: 'A'.repeat(64) },
      { codeSha256: 'g'.repeat(64) },
      { level: 'rollback' },
      { durationMs: -1 },
      { queries: { count: -1, totalMs: 0, truncated: false } },
      { environment: { key: 'production', name: 'Production', tag: 'live' } },
    ])
      expect(CodeRunSummarySchema.safeParse({ ...summary, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('CodeRunRecordSchema', () => {
  it('parses a record whose events hold a writes event and a redacted node', () => {
    const record = {
      ...summary,
      code: "Order::where('id', 7)->update(['paid' => true]);",
      events: [
        { type: 'status', code: 'started', detail: '8.3.12' },
        {
          type: 'query',
          sql: 'update orders set paid = ? where id = ?',
          bindings: [true, 7],
          timeMs: 1.5,
          connection: 'mysql',
          rows: 3,
        },
        { type: 'result', node: { type: 'redacted', reason: 'key' } },
        { type: 'writes', items: summary.writes },
        { type: 'status', code: 'rolledBack' },
        { type: 'status', code: 'complete' },
      ],
      snapshotTruncated: true,
    };
    expect(CodeRunRecordSchema.parse(record)).toEqual(record);
    expect(CodeRunRecordSchema.safeParse({ ...record, snapshotTruncated: undefined }).success).toBe(false);
  });
});

describe('CodeTimelineDataSchema', () => {
  const data: CodeTimelineData = {
    runId: 'run_1',
    level: 'apply',
    outcome: null,
    scratchpad: 'Mark orders paid',
    target: 'shop · Production (server web-1:/app)',
    approvalId: 'apr_1',
    durationMs: null,
    lintRules: ['sideEffect'],
    queries: null,
    writes: null,
    applyOf: 'run_0',
    php: null,
    codeSha256: sha,
    codeExcerpt: '€'.repeat(682), // 2046 bytes
  };

  it('parses an unfinished entry and a finished one', () => {
    expect(CodeTimelineDataSchema.parse(data)).toEqual(data);
    const done = {
      ...data,
      outcome: 'ok',
      durationMs: 800,
      queries: { count: 2, totalMs: 3 },
      writes: summary.writes,
      php: '8.3.12',
    };
    expect(CodeTimelineDataSchema.parse(done)).toEqual(done);
  });

  it('rejects an excerpt over 2 KiB counted in UTF-8 bytes, and an unknown lint rule', () => {
    expect(CodeTimelineDataSchema.safeParse({ ...data, codeExcerpt: '€'.repeat(683) }).success).toBe(false);
    expect(CodeTimelineDataSchema.safeParse({ ...data, codeExcerpt: 'a'.repeat(2048) }).success).toBe(true);
    expect(CodeTimelineDataSchema.safeParse({ ...data, lintRules: ['eval'] }).success).toBe(false);
  });

  it("is valid data for the code applet's codeRun entries of the Project timeline", () => {
    const event = {
      id: 'tl_1',
      projectId: 'p1',
      environmentKey: 'production',
      applet: 'code',
      kind: 'codeRun',
      outcome: null,
      summary: 'apply · Mark orders paid',
      targetRef: 'run_1',
      actor: { kind: 'user' },
      rung: 'typed',
      rungSource: 'personal',
      at: '2026-10-18T09:00:00.000Z',
      link: null,
      data: { ...data, writes: summary.writes, queries: { count: 2, totalMs: 3 } },
    };
    expect(TimelineEventSchema.parse(event)).toEqual(event);
  });
});

describe('Markdown export', () => {
  it('accepts absolute paths ending in .md on every platform', () => {
    for (const path of ['/tmp/run.md', 'C:\\runs\\Run.MD', 'D:/runs/run.Md'])
      expect(CodeMarkdownPathSchema.safeParse(path).success, path).toBe(true);
  });

  it('rejects a relative path and another extension', () => {
    for (const path of ['run.md', './run.md', 'notes.txt', '/tmp/notes.txt', '/tmp/run.md.txt', '/tmp/md'])
      expect(CodeMarkdownPathSchema.safeParse(path).success, path).toBe(false);
  });

  it('accepts at most 5 MiB of Markdown, counted in UTF-8 bytes', () => {
    expect(CodeMarkdownTextSchema.safeParse('a'.repeat(CODE_MARKDOWN_MAX_BYTES)).success).toBe(true);
    expect(CodeMarkdownTextSchema.safeParse('a'.repeat(CODE_MARKDOWN_MAX_BYTES + 1)).success).toBe(false);
    // 2 MiB of characters, 6 MiB of bytes.
    expect(CodeMarkdownTextSchema.safeParse('€'.repeat(2 * 1024 * 1024)).success).toBe(false);
  });
});
