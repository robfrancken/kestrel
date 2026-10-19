import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { CodeRunSummary, CodeScratchpadRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { CodeRunRow, ProjectRecordData } from '#core/store/types';
import { STORES, useStore, type StoreFixture } from './fixtures';

// Query-lens design §6.1: each scratchpad's stored runs, in both stores. Runs go with their scratchpad (personal) or
// their Project (shared), and the store prunes per scratchpad and against a total budget.

const data: ProjectRecordData = {
  name: 'shop',
  color: null,
  environments: [{ key: 'local', name: 'Local', tag: 'local' }],
  detected: {
    laravel: false,
    phpConstraint: null,
    nodeEngines: null,
    gitRemote: null,
    defaultBranch: null,
    envDatabase: null,
  },
  lastGoodFile: null,
};

const summary = (runId: string): CodeRunSummary => ({
  runId,
  startedAt: '2026-10-02T10:00:00.000Z',
  durationMs: 12,
  outcome: 'ok',
  level: 'dryRun',
  php: '8.3.12',
  projectId: null,
  environment: null,
  target: 'Local folder',
  queries: { count: 1, totalMs: 0.5, truncated: false },
  writes: null,
  applyOf: null,
  valuesKept: true,
  codeSha256: '0'.repeat(64),
});

const row = (runId: string, scratchpad: CodeScratchpadRef, bytes = 4): CodeRunRow => ({
  runId,
  scratchpad,
  summary: summary(runId),
  code: `// ${runId}`,
  snapshot: Buffer.alloc(bytes, runId.length),
});

/** A personal scratchpad and a shared file of a Project, with nothing stored yet. */
function refs(f: StoreFixture): {
  personal: CodeScratchpadRef;
  shared: CodeScratchpadRef;
  projectId: string;
} {
  const project = f.store.projects.insert({ rootPath: '/shop', data });
  const pad = f.store.codeScratchpads.insert({
    name: 'users',
    code: '',
    projectId: project.id,
    environmentKey: 'local',
  });
  return {
    personal: { source: 'personal', scratchpadId: pad.id },
    shared: { source: 'shared', projectId: project.id, fileName: 'users.php' },
    projectId: project.id,
  };
}

const runIds = (f: StoreFixture, ref: CodeScratchpadRef): string[] =>
  f.store.codeRuns.list(ref, { limit: 100 }).runs.map((run) => run.summary.runId);

describe.each(STORES)('%s store: code runs', (_name, make) => {
  const f = useStore(make);

  it('inserts and gets a run with its seq; null for an unknown id', () => {
    const { personal } = refs(f);
    f.store.codeRuns.insert(row('run_1', personal));
    const stored = f.store.codeRuns.get('run_1');
    expect(stored).toEqual({ ...row('run_1', personal), seq: stored?.seq });
    expect(stored?.seq).toBeGreaterThan(0);
    expect(Buffer.isBuffer(stored?.snapshot)).toBe(true);
    expect(f.store.codeRuns.get('nope')).toBeNull();
  });

  it('lists one scratchpad newest first, by storage order, in pages', () => {
    const { personal, shared, projectId } = refs(f);
    for (const id of ['a', 'b', 'c']) f.store.codeRuns.insert(row(id, personal));
    f.store.codeRuns.insert(row('s', shared));
    // Storage order, not wall-clock time (spec §6.6).
    f.store.codeRuns.insert({
      ...row('d', personal),
      summary: { ...summary('d'), startedAt: '2000-01-01T00:00:00Z' },
    });
    const first = f.store.codeRuns.list(personal, { limit: 2 });
    expect(first.runs.map((run) => run.summary.runId)).toEqual(['d', 'c']);
    expect(first.nextSeq).toBe(first.runs[1]?.seq);
    const second = f.store.codeRuns.list(personal, { beforeSeq: first.nextSeq as number, limit: 2 });
    expect(second.runs.map((run) => run.summary.runId)).toEqual(['b', 'a']);
    expect(second.nextSeq).toBeNull();
    expect(runIds(f, shared)).toEqual(['s']);
    expect(runIds(f, { source: 'shared', projectId, fileName: 'other.php' })).toEqual([]);
  });

  it('removes one run and clears one scratchpad', () => {
    const { personal, shared } = refs(f);
    f.store.codeRuns.insert(row('a', personal));
    f.store.codeRuns.insert(row('b', personal));
    f.store.codeRuns.insert(row('s', shared));
    f.store.codeRuns.remove('a');
    expect(f.store.codeRuns.get('a')).toBeNull();
    expect(runIds(f, personal)).toEqual(['b']);
    f.store.codeRuns.clear(personal);
    expect(runIds(f, personal)).toEqual([]);
    expect(runIds(f, shared)).toEqual(['s']);
    f.store.codeRuns.clear(shared);
    expect(runIds(f, shared)).toEqual([]);
  });

  it('prunes one scratchpad, or every scratchpad, to the newest runs', () => {
    const { personal, shared } = refs(f);
    for (const id of ['a', 'b', 'c']) f.store.codeRuns.insert(row(id, personal));
    for (const id of ['s1', 's2', 's3']) f.store.codeRuns.insert(row(id, shared));
    expect(f.store.codeRuns.pruneScratchpads(2, personal)).toBe(1);
    expect(runIds(f, personal)).toEqual(['c', 'b']);
    expect(runIds(f, shared)).toEqual(['s3', 's2', 's1']);
    expect(f.store.codeRuns.pruneScratchpads(1)).toBe(3);
    expect(runIds(f, personal)).toEqual(['c']);
    expect(runIds(f, shared)).toEqual(['s3']);
    expect(f.store.codeRuns.pruneScratchpads(5)).toBe(0);
    expect(f.store.codeRuns.pruneScratchpads(0, shared)).toBe(1);
    expect(runIds(f, shared)).toEqual([]);
    expect(f.store.codeRuns.pruneScratchpads(0)).toBe(1);
    expect(runIds(f, personal)).toEqual([]);
  });

  it('prunes the oldest runs across scratchpads until the stored snapshots fit the budget', () => {
    const { personal, shared } = refs(f);
    f.store.codeRuns.insert(row('a', personal, 40));
    f.store.codeRuns.insert(row('s', shared, 30));
    f.store.codeRuns.insert(row('b', personal, 20));
    f.store.codeRuns.insert(row('c', personal, 10));
    expect(f.store.codeRuns.pruneTotal(100)).toBe(0);
    expect(f.store.codeRuns.pruneTotal(50)).toBe(2);
    expect(runIds(f, personal)).toEqual(['c', 'b']);
    expect(runIds(f, shared)).toEqual([]);
    expect(f.store.codeRuns.pruneTotal(0)).toBe(2);
    expect(runIds(f, personal)).toEqual([]);
  });

  it('deletes a personal scratchpad with its runs', () => {
    const { personal } = refs(f);
    f.store.codeRuns.insert(row('a', personal));
    f.store.codeScratchpads.remove((personal as { scratchpadId: string }).scratchpadId);
    expect(f.store.codeRuns.get('a')).toBeNull();
  });

  it("removes a Project's shared runs with it and keeps the personal runs of its scratchpads", () => {
    const { personal, shared, projectId } = refs(f);
    f.store.codeRuns.insert(row('a', personal));
    f.store.codeRuns.insert(row('s', shared));
    f.store.projects.remove(projectId);
    expect(f.store.codeRuns.get('s')).toBeNull();
    expect(runIds(f, personal)).toEqual(['a']);
  });

  it("refuses a run whose scratchpad or Project doesn't exist", () => {
    expect(() => f.store.codeRuns.insert(row('a', { source: 'personal', scratchpadId: 'gone' }))).toThrow();
    expect(() =>
      f.store.codeRuns.insert(row('b', { source: 'shared', projectId: 'gone', fileName: 'x.php' })),
    ).toThrow();
    expect(f.store.codeRuns.get('a')).toBeNull();
    expect(f.store.codeRuns.get('b')).toBeNull();
  });

  it('copies what goes in and out', () => {
    const { personal } = refs(f);
    const input = row('a', personal);
    f.store.codeRuns.insert(input);
    input.summary.durationMs = 999;
    input.snapshot.fill(9);
    const stored = f.store.codeRuns.get('a');
    expect(stored?.summary.durationMs).toBe(12);
    expect(stored?.snapshot.equals(row('a', personal).snapshot)).toBe(true);
  });
});

describe('sqlite store: deleted code runs on disk', () => {
  const f = useStore((STORES[1] as (typeof STORES)[number])[1]);

  /** The database file and its WAL, as bytes. */
  const onDisk = (): Buffer =>
    Buffer.concat(
      ['suite.db', 'suite.db-wal']
        .map((name) => path.join(f.dir, name))
        .filter((file) => existsSync(file))
        .map((file) => readFileSync(file)),
    );

  it('overwrites removed and cleared runs in the file and the WAL, leaving the others', () => {
    const { personal, shared } = refs(f);
    // Larger than a page, so the snapshot also fills overflow pages.
    const secret = (runId: string): CodeRunRow => ({
      ...row(runId, runId === 'run_b' || runId === 'run_d' ? shared : personal),
      code: `secret code of ${runId}`,
      snapshot: Buffer.from(`secret output of ${runId};`.repeat(400)),
    });
    // Enough rows that inserting them splits pages and moves rows.
    const runIds = ['run_a', 'run_b', 'run_c', 'run_d', 'run_e', 'run_f', 'run_g', 'run_h'];
    for (const runId of runIds) f.store.codeRuns.insert(secret(runId));
    f.store.codeRuns.remove('run_a');
    f.store.codeRuns.clear(shared);

    const bytes = onDisk();
    for (const gone of ['run_a', 'run_b', 'run_d']) {
      expect(bytes.includes(`secret code of ${gone}`), gone).toBe(false);
      expect(bytes.includes(`secret output of ${gone}`), gone).toBe(false);
    }
    for (const kept of ['run_c', 'run_e', 'run_f', 'run_g', 'run_h']) {
      expect(bytes.includes(`secret output of ${kept}`), kept).toBe(true);
      expect(f.store.codeRuns.get(kept)?.snapshot, kept).toEqual(secret(kept).snapshot);
    }
  });
});
