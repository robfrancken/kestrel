import type { ReviewSubmission } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { ProjectRecordData, ReviewSessionRow, ReviewSubmissionRow } from '#core/store/types';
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
  createdAt: '2026-10-02T10:00:00.000Z',
  updatedAt: '2026-10-02T10:00:00.000Z',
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
  },
  posted: {
    review: { event: 'APPROVE', body: 'Approved' },
    record: { kind: 'checkRun', name: 'QA', conclusion: 'success', title: '1 of 1 passed', summary: '| … |' },
    comment: { body: '<!-- suite:review-summary -->' },
  },
  summary: 'Lovely.',
  login: 'ana',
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
