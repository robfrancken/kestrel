import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ReviewSubmission, RowsDiff } from '@suite/contracts';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { createSqliteStore } from '#core/store/sqlite';
import { MIGRATIONS, migrate } from '#core/store/sqlite/migrate';

import type {
  ProjectRecordData,
  ReviewEvidenceRow,
  ReviewNoteRow,
  ReviewSessionRow,
  ReviewCaptureRow,
  ReviewFindingRow,
  ReviewSubmissionRow,
} from '#core/store/types';
import { STORES, useStore, type StoreFixture } from './fixtures';

// Review design §3.3: test sessions, their results and their submissions, in both stores. A pull request has one
// session that isn't superseded; results and submissions go with their session; a removed Project leaves its sessions.

const shop = { host: 'github.com', owner: 'acme', name: 'shop' };
const sha = (c: string) => c.repeat(40);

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

const session = (id: string, patch: Partial<ReviewSessionRow> = {}): ReviewSessionRow => ({
  id,
  repository: shop,
  number: 128,
  title: 'Add bulk refunds',
  author: 'bob',
  mine: false,
  baseRef: 'main',
  testedSha: sha('a'),
  headSha: sha('a'),
  checklist: { kind: 'builtIn', id: null, name: 'Smoke test', check: 'QA', source: null },
  steps: [{ id: 'loads', title: 'Loads', detail: null, paths: [], addedByTester: false, extra: false }],
  target: { kind: 'none' },
  environment: { os: 'macOS 26', browser: null },
  projectId: null,
  environmentKey: null,
  state: 'open',
  closedAt: null,
  currentBaseRef: null,
  updatedFrom: null,
  notifiedSha: null,
  notifiedBase: null,
  notifiedMerged: false,
  mode: 'qa',
  explore: null,
  leftOut: 0,
  createdAt: '2026-10-02T10:00:00.000Z',
  updatedAt: '2026-10-02T10:00:00.000Z',
  ...patch,
});

/** A screenshot's row (review Phase 2 plan §3.4): its file is `<id>.<ext>` under the evidence folder. */
const evidence = (
  id: string,
  sessionId: string,
  patch: Partial<ReviewEvidenceRow> = {},
): ReviewEvidenceRow => ({
  id,
  sessionId,
  stepId: 'loads',
  mime: 'image/png',
  bytes: 1000,
  width: 1440,
  height: 900,
  sha: sha('a'),
  sha256: 'e'.repeat(64),
  createdAt: '2026-10-02T10:01:00.000Z',
  ...patch,
});

const submission = (id: string, sessionId: string): ReviewSubmissionRow => ({
  submission: {
    id,
    sessionId,
    verdict: 'approve',
    sha: sha('a'),
    state: 'partial',
    review: null,
    record: null,
    comment: null,
    error: null,
    at: '2026-10-02T10:05:00.000Z',
    external: null,
    unapproved: null,
  },
  posted: {
    review: { event: 'APPROVE', body: 'Approved' },
    record: { kind: 'checkRun', name: 'QA', conclusion: 'success', title: '1 of 1 passed', summary: '| … |' },
    comment: { body: '<!-- suite:review-summary -->' },
  },
  summary: 'Lovely.',
  login: 'ana',
});

const capture = (id: string, sessionId: string, patch: Partial<ReviewCaptureRow> = {}): ReviewCaptureRow => ({
  id,
  sessionId,
  stepId: 'loads',
  evidenceId: null,
  sha: sha('a'),
  url: 'https://shop.test/orders?token=…',
  console: [{ level: 'error', text: 'Refund failed', source: null, at: '2026-10-02T10:01:00.000Z' }],
  network: [],
  dropped: { console: 0, network: 2 },
  counts: { console: 1, errors: 1, requests: 0, failed: 0 },
  bytes: 120,
  createdAt: '2026-10-02T10:01:00.000Z',
  ...patch,
});

describe.each(STORES)('review sessions (%s store)', (_name, make) => {
  const fixture: StoreFixture = useStore(make);

  it('keeps one current session per pull request, and supersedes it in the same write', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    expect(() => store.reviewSessions.insert(session('s2'))).toThrow();
    expect(store.reviewSessions.current(shop, 128)?.id).toBe('s1');

    store.reviewSessions.insert(session('s2', { createdAt: '2026-10-02T11:00:00.000Z' }), 's1');
    expect(store.reviewSessions.current(shop, 128)?.id).toBe('s2');
    expect(store.reviewSessions.get('s1')).toMatchObject({
      state: 'superseded',
      updatedAt: '2026-10-02T11:00:00.000Z',
    });
    expect(store.reviewSessions.current(shop, 131)).toBeNull();
    expect(store.reviewSessions.current({ ...shop, name: 'blog' }, 128)).toBeNull();
  });

  it('lists newest first, by repository and state, and updates what changes', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1', { updatedAt: '2026-10-02T10:00:00.000Z' }));
    store.reviewSessions.insert(session('s2', { number: 131, updatedAt: '2026-10-02T12:00:00.000Z' }));
    store.reviewSessions.insert(
      session('s3', { repository: { ...shop, name: 'blog' }, updatedAt: '2026-10-02T11:00:00.000Z' }),
    );
    expect(store.reviewSessions.list({}, 10).map((s) => s.id)).toEqual(['s2', 's3', 's1']);
    expect(store.reviewSessions.list({ repository: shop }, 10).map((s) => s.id)).toEqual(['s2', 's1']);
    expect(store.reviewSessions.list({}, 1).map((s) => s.id)).toEqual(['s2']);

    store.reviewSessions.update('s1', {
      headSha: sha('b'),
      target: { kind: 'url', url: 'https://staging.acme.test' },
      environment: { os: 'macOS 26', browser: 'Safari' },
      state: 'submitted',
      updatedAt: '2026-10-02T13:00:00.000Z',
    });
    expect(store.reviewSessions.get('s1')).toMatchObject({
      headSha: sha('b'),
      testedSha: sha('a'),
      target: { kind: 'url', url: 'https://staging.acme.test' },
      environment: { browser: 'Safari' },
      state: 'submitted',
    });
    expect(store.reviewSessions.list({ state: 'submitted' }, 10).map((s) => s.id)).toEqual(['s1']);
    expect(() => store.reviewSessions.update('nope', { updatedAt: 'x' })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it("keeps a session when its Project goes, without the Project's environment", () => {
    const { store } = fixture;
    const project = store.projects.insert({ rootPath: '/work/shop', data });
    store.reviewSessions.insert(session('s1', { projectId: project.id, environmentKey: 'local' }));
    expect(store.reviewSessions.get('s1')).toMatchObject({ projectId: project.id, environmentKey: 'local' });
    store.projects.remove(project.id);
    expect(store.reviewSessions.get('s1')).toMatchObject({ projectId: null, environmentKey: null });
  });

  it("records a result and a note per step, keeping the note when it isn't given", () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewResults.set('s1', 'loads', 'fail', 'Blank page', '2026-10-02T10:01:00.000Z');
    store.reviewResults.set('s1', 'loads', 'pass', undefined, '2026-10-02T10:02:00.000Z');
    store.reviewResults.set('s1', 'added-totals', null, undefined, '2026-10-02T10:03:00.000Z');
    expect(store.reviewResults.list('s1')).toEqual([
      { stepId: 'added-totals', result: null, note: '', updatedAt: '2026-10-02T10:03:00.000Z' },
      { stepId: 'loads', result: 'pass', note: 'Blank page', updatedAt: '2026-10-02T10:02:00.000Z' },
    ]);
    store.reviewResults.retain('s1', ['loads']);
    expect(store.reviewResults.list('s1').map((r) => r.stepId)).toEqual(['loads']);
    expect(() => store.reviewResults.set('nope', 'loads', 'pass', undefined, 'x')).toThrow();
  });

  it('keeps each submission with the text it posts, and records parts as they are posted', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewSubmissions.insert(submission('sub1', 's1'));
    store.reviewSubmissions.insert(submission('sub2', 's1'));
    const posted: ReviewSubmission = {
      ...submission('sub1', 's1').submission,
      state: 'posted',
      review: { id: '11', url: 'https://github.com/acme/shop/pull/128#pullrequestreview-11' },
      comment: { id: '12', url: 'https://github.com/acme/shop/pull/128#issuecomment-12' },
      record: { kind: 'checkRun', id: '13', url: 'https://github.com/acme/shop/runs/13' },
    };
    store.reviewSubmissions.update(posted);
    expect(store.reviewSubmissions.get('sub1')).toEqual({ ...submission('sub1', 's1'), submission: posted });
    const failed = {
      ...submission('sub2', 's1').submission,
      error: { code: 'RATE_LIMITED' as const, message: 'Limit', retryable: true },
    };
    store.reviewSubmissions.update(failed);
    expect(store.reviewSubmissions.list('s1').map((row) => row.submission)).toEqual([posted, failed]);
    expect(() => store.reviewSubmissions.update({ ...failed, id: 'nope' })).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
  });

  it('keeps a GitLab sign-off’s external status check and its withdrawn approval (review Phase 3 PR 4)', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    const gitlab: ReviewSubmissionRow = {
      ...submission('sub1', 's1'),
      submission: { ...submission('sub1', 's1').submission, verdict: 'requestChanges', unapproved: false },
      posted: {
        ...submission('sub1', 's1').posted,
        externalCheck: { name: 'QA', status: 'failed' },
        unapprove: true,
      },
    };
    store.reviewSubmissions.insert(gitlab);
    expect(store.reviewSubmissions.get('sub1')).toEqual(gitlab);
    const posted: ReviewSubmission = {
      ...gitlab.submission,
      state: 'posted',
      external: { id: '61', url: 'https://gitlab.com/acme/shop/-/merge_requests/21' },
      unapproved: true,
    };
    store.reviewSubmissions.update(posted);
    expect(store.reviewSubmissions.get('sub1')?.submission).toEqual(posted);
  });

  it('removes a session with its results and submissions, and prunes sessions of long-closed pull requests', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1', { closedAt: '2026-06-01T00:00:00.000Z' }));
    store.reviewSessions.insert(session('s2', { number: 131, closedAt: '2026-09-30T00:00:00.000Z' }));
    store.reviewSessions.insert(session('s3', { number: 132 }));
    store.reviewResults.set('s1', 'loads', 'pass', undefined, 'x');
    store.reviewSubmissions.insert(submission('sub1', 's1'));
    expect(store.reviewSessions.pruneClosed('2026-07-04T00:00:00.000Z')).toBe(1);
    expect(store.reviewSessions.get('s1')).toBeNull();
    expect(store.reviewResults.list('s1')).toEqual([]);
    expect(store.reviewSubmissions.get('sub1')).toBeNull();
    store.reviewSessions.remove('s2');
    store.reviewSessions.remove('nope');
    expect(store.reviewSessions.list({}, 10).map((s) => s.id)).toEqual(['s3']);
  });
});

// Review Phase 2 plan §3.1–§3.4 (PR 2): what a session tracks after it starts, and its screenshots' rows.
describe.each(STORES)('review sessions and evidence, Phase 2 (%s store)', (_name, make) => {
  const fixture: StoreFixture = useStore(make);

  it('keeps the base as last seen, where Update came from, and what was notified', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    expect(store.reviewSessions.get('s1')).toMatchObject({
      currentBaseRef: null,
      updatedFrom: null,
      notifiedSha: null,
      notifiedBase: null,
      notifiedMerged: false,
    });
    store.reviewSessions.update('s1', {
      currentBaseRef: 'release',
      notifiedSha: sha('b'),
      notifiedBase: 'release',
      notifiedMerged: true,
      updatedAt: '2026-10-02T12:00:00.000Z',
    });
    expect(store.reviewSessions.get('s1')).toMatchObject({
      currentBaseRef: 'release',
      notifiedSha: sha('b'),
      notifiedBase: 'release',
      notifiedMerged: true,
    });
    const from = { sessionId: 's1', sha: sha('a'), comparison: 'ahead' } as const;
    store.reviewSessions.insert(session('s2', { updatedFrom: from, currentBaseRef: 'main' }), 's1');
    expect(store.reviewSessions.get('s2')).toMatchObject({ updatedFrom: from, currentBaseRef: 'main' });
  });

  it("keeps a session's screenshots oldest first, with the total across sessions", () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewSessions.insert(session('s2', { number: 131 }));
    store.reviewEvidence.insert(evidence('e2', 's1', { createdAt: '2026-10-02T10:02:00.000Z', bytes: 300 }));
    store.reviewEvidence.insert(evidence('e1', 's1', { bytes: 200 }));
    store.reviewEvidence.insert(evidence('e3', 's2', { mime: 'image/webp', bytes: 500 }));
    expect(store.reviewEvidence.list('s1').map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(store.reviewEvidence.get('e3')).toEqual(evidence('e3', 's2', { mime: 'image/webp', bytes: 500 }));
    expect(store.reviewEvidence.get('nope')).toBeNull();
    expect(store.reviewEvidence.totalBytes()).toBe(1000);
    store.reviewEvidence.remove('e2');
    store.reviewEvidence.remove('nope');
    expect(store.reviewEvidence.list('s1').map((e) => e.id)).toEqual(['e1']);
    expect(store.reviewEvidence.totalBytes()).toBe(700);
  });

  it('names the stored files no row has, for the sweep', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewEvidence.insert(evidence('e1', 's1'));
    expect(store.reviewEvidence.orphans(['e1', 'gone', 'e1-old'])).toEqual(['gone', 'e1-old']);
    expect(store.reviewEvidence.orphans([])).toEqual([]);
  });

  it('refuses a screenshot for an unknown session, and a second one with the same id', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    expect(() => store.reviewEvidence.insert(evidence('e1', 'nope'))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    store.reviewEvidence.insert(evidence('e1', 's1'));
    expect(() => store.reviewEvidence.insert(evidence('e1', 's1'))).toThrow();
  });

  it('moves the screenshots to the session that supersedes, in the same write, and nothing when it fails', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewEvidence.insert(evidence('e1', 's1'));
    store.reviewEvidence.insert(evidence('e2', 's1', { createdAt: '2026-10-02T10:02:00.000Z' }));
    // A second current session of the pull request is refused, and the evidence stays.
    expect(() => store.reviewSessions.insert(session('s2'))).toThrow();
    expect(store.reviewEvidence.list('s1')).toHaveLength(2);
    store.reviewSessions.insert(session('s2', { createdAt: '2026-10-02T11:00:00.000Z' }), 's1');
    expect(store.reviewEvidence.list('s1')).toEqual([]);
    expect(store.reviewEvidence.list('s2').map((e) => [e.id, e.sha])).toEqual([
      ['e1', sha('a')],
      ['e2', sha('a')],
    ]);
  });

  it("stores the new session's first results in the same write, and none when it fails", () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    const at = '2026-10-02T11:00:00.000Z';
    const results = [{ stepId: 'sign-in', result: 'pass' as const, note: 'Fine', updatedAt: at }];
    expect(() => store.reviewSessions.insert(session('s2'), undefined, results)).toThrow();
    expect(store.reviewResults.list('s2')).toEqual([]);
    store.reviewSessions.insert(session('s2', { createdAt: at }), 's1', results);
    expect(store.reviewResults.list('s2')).toEqual(results);
    expect(store.reviewResults.list('s1')).toEqual([]);
  });

  it('removes the screenshots with their session, and lists those of long-closed pull requests', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1', { closedAt: '2026-06-01T00:00:00.000Z' }));
    store.reviewSessions.insert(session('s2', { number: 131, closedAt: '2026-09-30T00:00:00.000Z' }));
    store.reviewSessions.insert(session('s3', { number: 132 }));
    store.reviewEvidence.insert(evidence('e1', 's1'));
    store.reviewEvidence.insert(evidence('e2', 's2'));
    store.reviewEvidence.insert(evidence('e3', 's3'));
    expect(store.reviewEvidence.olderThan('2026-07-04T00:00:00.000Z').map((e) => e.id)).toEqual(['e1']);
    expect(store.reviewSessions.pruneClosed('2026-07-04T00:00:00.000Z')).toBe(1);
    expect(store.reviewEvidence.get('e1')).toBeNull();
    store.reviewSessions.remove('s2');
    expect(store.reviewEvidence.get('e2')).toBeNull();
    expect(store.reviewEvidence.totalBytes()).toBe(1000);
  });
});

describe.each(STORES)('exploratory sessions, modes and notes, Phase 3 (%s store)', (_name, make) => {
  const fixture: StoreFixture = useStore(make);

  const note = (id: string, sessionId: string, patch: Partial<ReviewNoteRow> = {}): ReviewNoteRow => ({
    id,
    sessionId,
    kind: 'bug',
    text: 'Totals off by a cent',
    evidenceId: null,
    at: '2026-10-02T10:05:00.000Z',
    elapsedMs: 300_000,
    ...patch,
  });
  const explore = { charter: 'Explore refunds', minutes: 60 as const, runningSince: null, elapsedMs: 0 };

  it('keeps a session’s mode, its steps left out and its timer, which changes', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1', { mode: 'product', leftOut: 2, explore }));
    expect(store.reviewSessions.get('s1')).toMatchObject({ mode: 'product', leftOut: 2, explore });
    const running = { ...explore, runningSince: '2026-10-02T10:01:00.000Z' };
    store.reviewSessions.update('s1', { explore: running, updatedAt: '2026-10-02T10:01:00.000Z' });
    expect(store.reviewSessions.get('s1')?.explore).toEqual(running);
  });

  it('keeps notes oldest first, edits them, and loses a screenshot without losing the note', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1', { explore }));
    store.reviewEvidence.insert(evidence('e1', 's1'));
    store.reviewNotes.insert(note('n2', 's1', { at: '2026-10-02T10:06:00.000Z' }));
    store.reviewNotes.insert(note('n1', 's1', { evidenceId: 'e1' }));
    expect(store.reviewNotes.list('s1').map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(store.reviewNotes.get('n1')).toEqual(note('n1', 's1', { evidenceId: 'e1' }));
    expect(() => store.reviewNotes.insert(note('n3', 'nope'))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    store.reviewNotes.update(note('n2', 's1', { kind: 'question', text: 'Off by a cent?' }));
    expect(store.reviewNotes.get('n2')).toMatchObject({ kind: 'question', text: 'Off by a cent?' });
    store.reviewEvidence.remove('e1');
    expect(store.reviewNotes.get('n1')?.evidenceId).toBeNull();
    store.reviewNotes.remove('n2');
    expect(store.reviewNotes.list('s1').map((n) => n.id)).toEqual(['n1']);
    store.reviewSessions.remove('s1');
    expect(store.reviewNotes.get('n1')).toBeNull();
  });

  it('moves the notes with the session that supersedes', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1', { explore }));
    store.reviewNotes.insert(note('n1', 's1'));
    store.reviewSessions.insert(session('s2', { explore, createdAt: '2026-10-02T11:00:00.000Z' }), 's1');
    expect(store.reviewNotes.list('s1')).toEqual([]);
    expect(store.reviewNotes.list('s2').map((n) => n.id)).toEqual(['n1']);
  });
});

describe('the Phase 3 review migration (sqlite)', () => {
  it('reads a session written before it as a QA checklist session with no step left out', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-review-migration-'));
    try {
      const file = path.join(dir, 'suite.db');
      const db = new Database(file);
      db.pragma('foreign_keys = ON');
      migrate(
        db,
        MIGRATIONS.filter((m) => m.version <= 21),
      );
      db.prepare(
        `INSERT INTO review_sessions (id, host, owner, repo, number, title, author, mine, base_ref, tested_sha, head_sha,
           checklist, steps, target, environment, project_id, environment_key, state, closed_at, created_at, updated_at)
         VALUES ('old', 'github.com', 'acme', 'shop', 128, 'Add bulk refunds', 'bob', 0, 'main', ?, ?, ?, '[]',
           '{"kind":"none"}', '{"os":"macOS 26","browser":null}', NULL, NULL, 'open', NULL, ?, ?)`,
      ).run(
        sha('a'),
        sha('a'),
        JSON.stringify({ kind: 'builtIn', id: null, name: 'Smoke test', check: 'QA', source: null }),
        '2026-10-02T10:00:00.000Z',
        '2026-10-02T10:00:00.000Z',
      );
      db.close();
      const store = createSqliteStore(file);
      try {
        expect(store.reviewSessions.get('old')).toMatchObject({ mode: 'qa', explore: null, leftOut: 0 });
        expect(store.reviewNotes.list('old')).toEqual([]);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.each(STORES)('review window captures and remembered hosts, Phase 3 (%s store)', (_name, make) => {
  const fixture: StoreFixture = useStore(make);

  it('keeps a capture with its screenshot, oldest first, counting its bytes, and goes with its session', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewEvidence.insert(evidence('e1', 's1'));
    store.reviewCaptures.insert(capture('c2', 's1', { createdAt: '2026-10-02T10:02:00.000Z', bytes: 80 }));
    store.reviewCaptures.insert(capture('c1', 's1', { evidenceId: 'e1' }));
    expect(store.reviewCaptures.list('s1').map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(store.reviewCaptures.get('c1')).toEqual(capture('c1', 's1', { evidenceId: 'e1' }));
    expect(store.reviewCaptures.totalBytes()).toBe(200);
    expect(() => store.reviewCaptures.insert(capture('c3', 'nope'))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );

    // The screenshot goes: the capture stays, without it.
    store.reviewEvidence.remove('e1');
    expect(store.reviewCaptures.get('c1')?.evidenceId).toBeNull();
    store.reviewCaptures.remove('c2');
    expect(store.reviewCaptures.list('s1').map((c) => c.id)).toEqual(['c1']);
    store.reviewSessions.remove('s1');
    expect(store.reviewCaptures.get('c1')).toBeNull();
  });

  it('keeps the side a side-by-side window’s capture names (review Phase 3 plan §3.6, migration 035)', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewCaptures.insert(capture('c1', 's1', { side: 'base' }));
    store.reviewCaptures.insert(capture('c2', 's1', { createdAt: '2026-10-02T10:02:00.000Z' }));
    expect(store.reviewCaptures.get('c1')?.side).toBe('base');
    expect(store.reviewCaptures.get('c2')).not.toHaveProperty('side');
    expect(store.reviewCaptures.summaries('s1').map((c) => c.side)).toEqual(['base', undefined]);
  });

  it('lists summaries without entries, and removes the captures of pull requests closed before a time', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1', { closedAt: '2026-06-01T00:00:00.000Z' }));
    store.reviewSessions.insert(session('s2', { number: 131, closedAt: '2026-09-30T00:00:00.000Z' }));
    store.reviewSessions.insert(session('s3', { number: 132 }));
    store.reviewCaptures.insert(capture('c1', 's1'));
    store.reviewCaptures.insert(capture('c2', 's2'));
    store.reviewCaptures.insert(capture('c3', 's3'));
    expect(store.reviewCaptures.summaries('s1')).toEqual([
      {
        id: 'c1',
        sessionId: 's1',
        stepId: 'loads',
        evidenceId: null,
        sha: sha('a'),
        url: 'https://shop.test/orders?token=…',
        counts: { console: 1, errors: 1, requests: 0, failed: 0 },
        createdAt: '2026-10-02T10:01:00.000Z',
      },
    ]);
    expect(store.reviewCaptures.removeClosedBefore('2026-07-01T00:00:00.000Z')).toBe(1);
    expect(store.reviewCaptures.get('c1')).toBeNull();
    expect(store.reviewCaptures.summaries('s2').map((c) => c.id)).toEqual(['c2']);
    expect(store.reviewCaptures.summaries('s3').map((c) => c.id)).toEqual(['c3']);
  });

  it('moves the captures with the session that supersedes', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewCaptures.insert(capture('c1', 's1'));
    store.reviewSessions.insert(session('s2', { createdAt: '2026-10-02T11:00:00.000Z' }), 's1');
    expect(store.reviewCaptures.list('s1')).toEqual([]);
    expect(store.reviewCaptures.list('s2').map((c) => c.id)).toEqual(['c1']);
  });

  it('remembers hosts per repository, whatever the case of its owner and name, once each', () => {
    const { store } = fixture;
    const repository = { host: 'github.com', owner: 'Acme', name: 'Shop' };
    store.reviewBrowseHosts.add(
      repository,
      { host: 'cdn.example.dev', port: 443 },
      '2026-10-02T10:00:00.000Z',
    );
    store.reviewBrowseHosts.add(
      repository,
      { host: 'api.example.dev', port: 8443 },
      '2026-10-02T10:01:00.000Z',
    );
    store.reviewBrowseHosts.add(
      repository,
      { host: 'cdn.example.dev', port: 443 },
      '2026-10-02T10:02:00.000Z',
    );
    const same = { host: 'github.com', owner: 'acme', name: 'shop' };
    expect(store.reviewBrowseHosts.list(same)).toEqual([
      { host: 'cdn.example.dev', port: 443 },
      { host: 'api.example.dev', port: 8443 },
    ]);
    expect(store.reviewBrowseHosts.list({ ...same, name: 'other' })).toEqual([]);
    store.reviewBrowseHosts.remove(same, { host: 'cdn.example.dev', port: 443 });
    expect(store.reviewBrowseHosts.list(repository)).toEqual([{ host: 'api.example.dev', port: 8443 }]);
  });
});

describe.each(STORES)('findings, WP 14.14a (%s store)', (_name, make) => {
  const fixture: StoreFixture = useStore(make);

  const diff: RowsDiff = {
    id: '0192f3a4-7b2c-4d4e-9f90-00000000d1ff',
    tables: [
      { name: 'refunds', inserted: [{ id: 7 }], updated: [], deleted: [], omitted: 0, keyless: false },
    ],
    omittedTables: 0,
  };
  const finding = (
    id: string,
    sessionId: string,
    patch: Partial<ReviewFindingRow> = {},
  ): ReviewFindingRow => ({
    id,
    sessionId,
    stepId: 'loads',
    sha: sha('a'),
    title: 'Refunding fails',
    description: '',
    url: null,
    evidenceId: null,
    captureId: null,
    siteId: null,
    requests: [],
    requestsOmitted: 0,
    requestsInvalid: 0,
    diff: null,
    diffState: 'notTracked',
    posted: [],
    counts: { requests: 0, queries: 0, exceptions: 0, logs: 0, mail: 0, jobs: 0, tables: 0, rows: 0 },
    bytes: 300,
    createdAt: '2026-10-02T10:01:00.000Z',
    ...patch,
  });

  it('keeps findings oldest first with their bytes, records posts, and goes with its session', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1'));
    store.reviewEvidence.insert(evidence('e1', 's1'));
    store.reviewFindings.insert(finding('f2', 's1', { createdAt: '2026-10-02T10:02:00.000Z', bytes: 100 }));
    store.reviewCaptures.insert(capture('c1', 's1', { evidenceId: 'e1' }));
    const counts = { requests: 0, queries: 0, exceptions: 0, logs: 0, mail: 0, jobs: 0, tables: 1, rows: 1 };
    const first = finding('f1', 's1', {
      evidenceId: 'e1',
      captureId: 'c1',
      diff,
      diffState: 'ready',
      counts,
    });
    store.reviewFindings.insert(first);
    // The list reads the summary alone: title, counts, whether the screenshot and the capture are kept, the posts.
    expect(store.reviewFindings.summaries('s1')).toEqual([
      {
        id: 'f1',
        sessionId: 's1',
        stepId: 'loads',
        sha: sha('a'),
        title: 'Refunding fails',
        counts,
        screenshot: true,
        capture: true,
        posted: [],
        createdAt: '2026-10-02T10:01:00.000Z',
      },
      expect.objectContaining({ id: 'f2', screenshot: false, capture: false }),
    ]);
    expect(store.reviewFindings.get('f1')).toEqual(first);
    expect(store.reviewFindings.count('s1')).toBe(2);
    expect(store.reviewFindings.totalBytes()).toBe(400);
    expect(() => store.reviewFindings.insert(finding('f3', 'nope'))).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );
    expect(() => store.reviewFindings.insert(finding('f1', 's1'))).toThrow(
      expect.objectContaining({ code: 'INTERNAL' }),
    );

    const post = {
      as: 'issue' as const,
      url: 'https://github.com/acme/shop/issues/9',
      at: '2026-10-02T10:05:00.000Z',
    };
    store.reviewFindings.addPost('f1', post);
    expect(store.reviewFindings.get('f1')?.posted).toEqual([post]);
    expect(() => store.reviewFindings.addPost('nope', post)).toThrow(
      expect.objectContaining({ code: 'NOT_FOUND' }),
    );

    // The step diff is found by its id: snapshots.diff.get's copy once the core restarted.
    expect(store.reviewFindings.diff(diff.id)).toEqual(diff);
    expect(store.reviewFindings.diff('0192f3a4-7b2c-4d4e-9f90-000000000000')).toBeNull();

    // The screenshot and the capture go: the finding stays, without them.
    store.reviewEvidence.remove('e1');
    store.reviewCaptures.remove('c1');
    expect(store.reviewFindings.get('f1')).toMatchObject({ evidenceId: null, captureId: null });
    store.reviewFindings.remove('f2');
    store.reviewFindings.remove('nope');
    expect(store.reviewFindings.summaries('s1').map((f) => f.id)).toEqual(['f1']);
    store.reviewSessions.remove('s1');
    expect(store.reviewFindings.get('f1')).toBeNull();
    expect(store.reviewFindings.diff(diff.id)).toBeNull();
  });

  it('moves findings with the session that supersedes, and removes those of pull requests closed before a time', () => {
    const { store } = fixture;
    store.reviewSessions.insert(session('s1', { closedAt: '2026-06-01T00:00:00.000Z' }));
    store.reviewSessions.insert(session('s2', { number: 131 }));
    store.reviewFindings.insert(finding('f1', 's1'));
    store.reviewFindings.insert(finding('f2', 's2'));
    expect(store.reviewFindings.removeClosedBefore('2026-07-01T00:00:00.000Z')).toBe(1);
    expect(store.reviewFindings.get('f1')).toBeNull();
    store.reviewSessions.insert(session('s3', { number: 131, createdAt: '2026-10-02T11:00:00.000Z' }), 's2');
    expect(store.reviewFindings.summaries('s2')).toEqual([]);
    expect(store.reviewFindings.summaries('s3').map((f) => f.id)).toEqual(['f2']);
  });
});

describe('the findings summary migration (sqlite)', () => {
  // A finding as migration 025 stored it: its title and its step diff inside the bundle, nothing counted.
  const diff: RowsDiff = {
    id: '0192f3a4-7b2c-4d4e-9f90-00000000d1ff',
    tables: [
      {
        name: 'refunds',
        inserted: [{ id: 7 }, { id: 8 }],
        updated: [],
        deleted: [{ id: 2 }],
        omitted: 0,
        keyless: false,
      },
      {
        name: 'orders',
        inserted: [],
        updated: [{ key: { id: 3 }, changes: { status: { from: 'paid', to: 'refunded' } } }],
        deleted: [],
        omitted: 0,
        keyless: false,
      },
    ],
    omittedTables: 0,
  };
  const requests = [
    { queries: [{}, {}], exceptions: [{}], logs: [{}, {}, {}], mail: [], jobs: [{}] },
    { queries: [{}], exceptions: [], logs: [], mail: [{}], jobs: [] },
  ];
  const bundle = (title: string, withDiff: RowsDiff | null) =>
    JSON.stringify({
      title,
      description: 'Press Refund',
      url: null,
      siteId: null,
      requests: withDiff ? requests : [],
      requestsOmitted: 0,
      requestsInvalid: 0,
      diff: withDiff,
      diffState: withDiff ? 'ready' : 'notTracked',
    });

  it('moves the title, the counts and the diff out of the bundle, and lists and finds diffs without reading it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-review-migration-'));
    try {
      const file = path.join(dir, 'suite.db');
      const db = new Database(file);
      db.pragma('foreign_keys = ON');
      migrate(
        db,
        MIGRATIONS.filter((m) => m.version <= 25),
      );
      db.prepare(
        `INSERT INTO review_sessions (id, host, owner, repo, number, title, author, mine, base_ref, tested_sha, head_sha,
           checklist, steps, target, environment, project_id, environment_key, state, closed_at, created_at, updated_at)
         VALUES ('old', 'github.com', 'acme', 'shop', 128, 'Add bulk refunds', 'bob', 0, 'main', ?, ?, ?, '[]',
           '{"kind":"none"}', '{"os":"macOS 26","browser":null}', NULL, NULL, 'open', NULL, ?, ?)`,
      ).run(
        sha('a'),
        sha('a'),
        JSON.stringify({ kind: 'builtIn', id: null, name: 'Smoke test', check: 'QA', source: null }),
        '2026-10-02T10:00:00.000Z',
        '2026-10-02T10:00:00.000Z',
      );
      const insert = db.prepare(
        `INSERT INTO review_findings (id, session_id, step_id, evidence_id, capture_id, commit_sha, diff_id, bundle,
           posted, bytes, created_at)
         VALUES (?, 'old', 'loads', NULL, NULL, ?, ?, ?, '[]', 900, ?)`,
      );
      insert.run('f1', sha('a'), diff.id, bundle('Refunding fails', diff), '2026-10-02T10:01:00.000Z');
      insert.run('f2', sha('a'), null, bundle('Totals are off', null), '2026-10-02T10:02:00.000Z');
      db.close();

      let store = createSqliteStore(file);
      try {
        expect(store.reviewFindings.summaries('old')).toEqual([
          expect.objectContaining({
            id: 'f1',
            title: 'Refunding fails',
            counts: { requests: 2, queries: 3, exceptions: 1, logs: 3, mail: 1, jobs: 1, tables: 2, rows: 4 },
          }),
          expect.objectContaining({
            id: 'f2',
            title: 'Totals are off',
            counts: { requests: 0, queries: 0, exceptions: 0, logs: 0, mail: 0, jobs: 0, tables: 0, rows: 0 },
          }),
        ]);
        expect(store.reviewFindings.get('f1')).toMatchObject({
          title: 'Refunding fails',
          description: 'Press Refund',
          requests,
          diff,
          diffState: 'ready',
          bytes: 900,
        });
        expect(store.reviewFindings.get('f2')).toMatchObject({ title: 'Totals are off', diff: null });
      } finally {
        store.close();
      }

      // What the list and the diff lookup read stays out of the bundle: they work with it unreadable.
      const raw = new Database(file);
      const kept = raw.prepare('SELECT bundle FROM review_findings WHERE id = ?').pluck().get('f1') as string;
      const keys = Object.keys(JSON.parse(kept) as object);
      expect(keys).not.toContain('title');
      expect(keys).not.toContain('diff');
      raw.prepare("UPDATE review_findings SET bundle = '{'").run();
      raw.close();
      store = createSqliteStore(file);
      try {
        expect(store.reviewFindings.summaries('old').map((f) => f.title)).toEqual([
          'Refunding fails',
          'Totals are off',
        ]);
        expect(store.reviewFindings.diff(diff.id)).toEqual(diff);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the Phase 2 review migration (sqlite)', () => {
  it('reads a session written before it with its new fields empty', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'suite-review-migration-'));
    try {
      const file = path.join(dir, 'suite.db');
      const db = new Database(file);
      db.pragma('foreign_keys = ON');
      migrate(
        db,
        MIGRATIONS.filter((m) => m.version <= 16),
      );
      db.prepare(
        `INSERT INTO review_sessions (id, host, owner, repo, number, title, author, mine, base_ref, tested_sha, head_sha,
           checklist, steps, target, environment, project_id, environment_key, state, closed_at, created_at, updated_at)
         VALUES ('old', 'github.com', 'acme', 'shop', 128, 'Add bulk refunds', 'bob', 0, 'main', ?, ?, ?, '[]',
           '{"kind":"none"}', '{"os":"macOS 26","browser":null}', NULL, NULL, 'submitted', NULL, ?, ?)`,
      ).run(
        sha('a'),
        sha('a'),
        JSON.stringify({ kind: 'builtIn', id: null, name: 'Smoke test', check: 'QA', source: null }),
        '2026-10-02T10:00:00.000Z',
        '2026-10-02T10:00:00.000Z',
      );
      db.close();
      const store = createSqliteStore(file);
      try {
        expect(store.reviewSessions.get('old')).toMatchObject({
          state: 'submitted',
          currentBaseRef: null,
          updatedFrom: null,
          notifiedSha: null,
          notifiedBase: null,
          notifiedMerged: false,
        });
        expect(store.reviewEvidence.list('old')).toEqual([]);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
