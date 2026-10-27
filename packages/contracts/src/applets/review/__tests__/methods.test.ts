import { describe, expect, it } from 'vitest';

import { CORE_METHODS } from '#contracts/methods';
import {
  parsePullText,
  parseRepoText,
  PULLS_LIST_MAX,
  PullDetailSchema,
  REPOSITORIES_LIST_MAX,
  REVIEW_METHODS,
  SESSIONS_LIST_MAX,
  stepCounts,
  verdictBlocks,
  type ReviewStep,
} from '../index';

// Review design §3.5 and §3.6: what review.* accepts, the text forms of repositories and pull requests, and the verdict
// rules the finish dialog and both cores share.

const repository = { host: 'github.com', owner: 'acme', name: 'shop' };
const sha = 'a'.repeat(40);
const params = <M extends keyof typeof REVIEW_METHODS>(name: M) => CORE_METHODS[name].params;

describe('review.* params (review design §3.6)', () => {
  it('resolves either a Project or typed text, never both or neither', () => {
    const resolve = params('review.repositories.resolve');
    expect(resolve.safeParse({ projectId: 'p1' }).success).toBe(true);
    expect(resolve.safeParse({ text: ' acme/shop ' }).success).toBe(true);
    expect(resolve.safeParse({}).success).toBe(false);
    expect(resolve.safeParse({ projectId: 'p1', text: 'acme/shop' }).success).toBe(false);
  });

  it('checks every part of a repository, since each ends up in an API path', () => {
    const list = params('review.pulls.list');
    expect(list.safeParse({ repository, filter: 'reviewRequested' }).success).toBe(true);
    expect(list.safeParse({ repository, filter: 'assigned' }).success).toBe(false);
    for (const bad of [
      { ...repository, owner: '../x' },
      { ...repository, name: '..' },
      { ...repository, name: 'a/b' },
      { ...repository, host: 'GitHub.com' },
      { ...repository, owner: 'a?b' },
    ])
      expect(list.safeParse({ repository: bad, filter: 'all' }).success, JSON.stringify(bad)).toBe(false);
    expect(params('review.pulls.get').safeParse({ repository, number: 0 }).success).toBe(false);
    expect(
      params('review.checklists.list').safeParse({ repository, baseRef: '--upload-pack=x' }).success,
    ).toBe(false);
    expect(params('review.checklists.list').safeParse({ repository, baseRef: 'release/2.0' }).success).toBe(
      true,
    );
  });

  it('starts a session with a file, built-in or ad-hoc checklist', () => {
    const start = params('review.sessions.start');
    for (const checklist of [
      { kind: 'file', id: 'smoke' },
      { kind: 'builtIn' },
      { kind: 'adhoc', name: 'Quick look', steps: ['Opens', 'Saves'] },
    ])
      expect(start.safeParse({ repository, number: 128, checklist }).success, checklist.kind).toBe(true);
    expect(
      start.safeParse({ repository, number: 128, checklist: { kind: 'adhoc', name: 'x', steps: [] } })
        .success,
    ).toBe(false);
    expect(
      start.safeParse({ repository, number: 128, checklist: { kind: 'file', id: 'Bad Id' } }).success,
    ).toBe(false);
  });

  it("patches only the target, the browser and the tester's own steps", () => {
    const update = params('review.sessions.update');
    const ok = (patch: unknown) => update.safeParse({ sessionId: 's1', patch }).success;
    expect(ok({ target: { kind: 'url', url: 'http://127.0.0.1:8000/orders' } })).toBe(true);
    expect(ok({ target: { kind: 'url', url: 'file:///etc/passwd' } })).toBe(false);
    expect(ok({ target: { kind: 'url', url: 'javascript:alert(1)' } })).toBe(false);
    // The target is posted to the pull request: never with credentials in it.
    for (const url of [
      'https://qa:hunter2@staging.acme.com/',
      'https://qa@staging.acme.com',
      'http://a:b@127.0.0.1:8000',
    ])
      expect(ok({ target: { kind: 'url', url } }), url).toBe(false);
    expect(ok({ target: { kind: 'url', url: 'https://staging.acme.com/users/@ana?x=a@b#c' } })).toBe(true);
    expect(ok({ target: { kind: 'site', branch: 'pr-128', siteId: null } })).toBe(true);
    expect(ok({ environment: { browser: 'Safari' } })).toBe(true);
    expect(ok({ environment: { os: 'Haiku' } })).toBe(false);
    expect(ok({ extraSteps: ['Totals update without a reload'] })).toBe(true);
    expect(ok({ state: 'submitted' })).toBe(false);
  });

  it('bounds notes and summaries', () => {
    const setStep = params('review.sessions.setStep');
    expect(
      setStep.safeParse({ sessionId: 's1', stepId: 'refunds', result: null, note: 'x'.repeat(4000) }).success,
    ).toBe(true);
    expect(
      setStep.safeParse({ sessionId: 's1', stepId: 'refunds', result: 'fail', note: 'x'.repeat(4001) })
        .success,
    ).toBe(false);
    expect(setStep.safeParse({ sessionId: 's1', stepId: 'refunds', result: 'skipped' }).success).toBe(false);
    const preview = params('review.submit.preview');
    expect(preview.safeParse({ sessionId: 's1', verdict: 'approve', summary: '' }).success).toBe(true);
    expect(
      preview.safeParse({ sessionId: 's1', verdict: 'approve', summary: 'x'.repeat(4001) }).success,
    ).toBe(false);
  });

  it('posts a previewed hash, optionally acknowledging a moved head, or retries a partial submission', () => {
    const post = params('review.submit.post');
    const previewHash = 'b'.repeat(64);
    expect(post.safeParse({ sessionId: 's1', previewHash }).success).toBe(true);
    expect(post.safeParse({ sessionId: 's1', previewHash, acknowledge: ['headMoved'] }).success).toBe(true);
    expect(post.safeParse({ sessionId: 's1', previewHash, acknowledge: ['ownPullRequest'] }).success).toBe(
      false,
    );
    expect(post.safeParse({ sessionId: 's1', retry: 'sub1' }).success).toBe(true);
    expect(post.safeParse({ sessionId: 's1', previewHash, retry: 'sub1' }).success).toBe(false);
    expect(post.safeParse({ sessionId: 's1', previewHash: 'B'.repeat(64) }).success).toBe(false);
  });

  it('caps a pull request body at 64 KB', () => {
    const detail = {
      repository,
      number: 128,
      title: 'Add bulk refunds',
      url: 'https://github.com/acme/shop/pull/128',
      author: { login: 'ana-dev', association: 'MEMBER' },
      headRef: 'feature/refunds',
      headSha: sha,
      baseRef: 'main',
      fork: false,
      draft: false,
      updatedAt: '2026-10-21T08:00:00Z',
      reviewRequestedFromMe: true,
      mine: false,
      lastSession: null,
      commits: 4,
      changedFiles: 9,
    };
    expect(PullDetailSchema.safeParse({ ...detail, body: 'x'.repeat(64 * 1024) }).success).toBe(true);
    expect(PullDetailSchema.safeParse({ ...detail, body: 'x'.repeat(64 * 1024 + 1) }).success).toBe(false);
  });
});

describe('repository and pull request text (review design §2.1, §3.3)', () => {
  it('reads owner/name, host/owner/name, URLs and git remotes', () => {
    const shop = repository;
    expect(parseRepoText('acme/shop')).toEqual(shop);
    expect(parseRepoText(' https://github.com/acme/shop/pull/12/files ')).toEqual(shop);
    expect(parseRepoText('https://github.com/acme/shop.git')).toEqual(shop);
    expect(parseRepoText('git@github.com:acme/shop.git')).toEqual(shop);
    expect(parseRepoText('ssh://git@GitHub.com:22/acme/shop.git')).toEqual(shop);
    expect(parseRepoText('github.acme.internal/acme/shop')).toEqual({
      ...shop,
      host: 'github.acme.internal',
    });
    expect(parseRepoText('git@acme.ghe.com:acme/shop.git')).toEqual({ ...shop, host: 'acme.ghe.com' });
    expect(parseRepoText('acme/.github')).toEqual({ ...shop, name: '.github' });
    expect(parseRepoText('shop', 'github.acme.internal')).toBeNull();
    expect(parseRepoText('acme/shop', 'github.acme.internal')).toEqual({
      ...shop,
      host: 'github.acme.internal',
    });
  });

  it('refuses text that names no repository', () => {
    for (const text of [
      '',
      'acme',
      'acme/shop/extra',
      'acme/..',
      '../shop',
      'https://github.com/acme',
      'acme/sh op',
    ])
      expect(parseRepoText(text), text).toBeNull();
  });

  it('reads pull requests by URL, owner/name#n, #n or n', () => {
    expect(parsePullText('https://github.com/acme/shop/pull/128')).toEqual({ repository, number: 128 });
    expect(parsePullText('https://github.com/acme/shop/pull/128/files#diff')).toEqual({
      repository,
      number: 128,
    });
    expect(parsePullText('acme/shop#128')).toEqual({ repository, number: 128 });
    expect(parsePullText('#128')).toEqual({ repository: null, number: 128 });
    expect(parsePullText(' 128 ')).toEqual({ repository: null, number: 128 });
    for (const text of [
      '0',
      '#x',
      'acme/shop',
      'https://github.com/acme/shop/issues/3',
      'http://github.com/acme/shop/pull/1',
    ])
      expect(parsePullText(text), text).toBeNull();
  });
});

describe('verdict rules (review design §3.5)', () => {
  const step = (result: ReviewStep['result']): ReviewStep => ({
    id: `s-${String(result)}`,
    title: 'Step',
    detail: null,
    paths: [],
    addedByTester: false,
    fromPullRequest: false,
    retest: false,
    previous: null,
    evidence: 0,
    captures: 0,
    roles: [],
    result,
    note: '',
  });

  it("offers Approve only with every step answered and none failed, on someone else's pull request", () => {
    expect(verdictBlocks({ mine: false, steps: [step('pass'), step('na'), step('blocked')] })).toEqual({
      approve: null,
      requestChanges: null,
      comment: null,
    });
    expect(verdictBlocks({ mine: false, steps: [step('pass'), step(null)] }).approve).toBe('stepsUnanswered');
    expect(verdictBlocks({ mine: false, steps: [step('fail'), step(null)] }).approve).toBe('stepsFailed');
  });

  it('offers only Comment only on your own pull request', () => {
    expect(verdictBlocks({ mine: true, steps: [step('pass')] })).toEqual({
      approve: 'ownPullRequest',
      requestChanges: 'ownPullRequest',
      comment: null,
    });
  });

  it('counts results', () => {
    expect(stepCounts([step('pass'), step('pass'), step('fail'), step('na'), step(null)])).toEqual({
      total: 5,
      pass: 2,
      fail: 1,
      blocked: 0,
      na: 1,
    });
  });
});

describe('review.* bounds (review of #145)', () => {
  const results = <M extends keyof typeof REVIEW_METHODS>(name: M) => CORE_METHODS[name].result;
  const many = (n: number, item: unknown) => Array.from({ length: n }, () => item);
  const summary = {
    repository,
    number: 128,
    title: 'Add bulk refunds',
    url: 'https://github.com/acme/shop/pull/128',
    author: { login: 'ana-dev', association: 'MEMBER' },
    headRef: 'feature/refunds',
    headSha: sha,
    baseRef: 'main',
    fork: false,
    draft: false,
    updatedAt: '2026-10-21T08:00:00Z',
    reviewRequestedFromMe: true,
    mine: false,
    lastSession: null,
  };

  it("applies git's ref-name rules (isRefName, shared with sites)", () => {
    const checklists = params('review.checklists.list');
    for (const baseRef of [
      'a..b',
      'x.lock',
      'a//b',
      '/main',
      'main.',
      'a:b',
      '@',
      'a@{1}',
      'with space',
      '+main',
    ])
      expect(checklists.safeParse({ repository, baseRef }).success, baseRef).toBe(false);
    for (const baseRef of ['main', 'release/1.x', 'feature/refunds-2'])
      expect(checklists.safeParse({ repository, baseRef }).success, baseRef).toBe(true);
  });

  it('caps every list', () => {
    const repositories = results('review.repositories.list');
    expect(repositories.safeParse({ items: [repository], truncated: true }).success).toBe(true);
    expect(repositories.safeParse([repository]).success).toBe(false);
    expect(
      repositories.safeParse({ items: many(REPOSITORIES_LIST_MAX + 1, repository), truncated: true }).success,
    ).toBe(false);
    expect(results('review.pulls.list').safeParse(many(PULLS_LIST_MAX, summary)).success).toBe(true);
    expect(results('review.pulls.list').safeParse(many(PULLS_LIST_MAX + 1, summary)).success).toBe(false);
    expect(results('review.sessions.list').safeParse(many(SESSIONS_LIST_MAX + 1, {})).success).toBe(false);
    const checklist = {
      id: 'c',
      name: 'C',
      default: false,
      check: 'QA',
      steps: [{ id: 's', title: 'S', detail: null, paths: [] }],
    };
    const base = { check: 'QA', source: null, problem: null };
    expect(
      results('review.checklists.list').safeParse({ ...base, checklists: many(20, checklist) }).success,
    ).toBe(true);
    expect(
      results('review.checklists.list').safeParse({ ...base, checklists: many(21, checklist) }).success,
    ).toBe(false);
  });

  it('caps the strings a code host sends', () => {
    const pulls = results('review.pulls.list');
    expect(pulls.safeParse([{ ...summary, title: 'x'.repeat(1025) }]).success).toBe(false);
    expect(pulls.safeParse([{ ...summary, url: `https://github.com/${'x'.repeat(2048)}` }]).success).toBe(
      false,
    );
    expect(
      pulls.safeParse([{ ...summary, author: { login: 'x'.repeat(101), association: 'NONE' } }]).success,
    ).toBe(false);
  });
});
