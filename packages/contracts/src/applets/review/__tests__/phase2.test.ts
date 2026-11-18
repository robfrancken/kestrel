import { describe, expect, it } from 'vitest';

import { CORE_METHODS } from '#contracts/methods';
import { schemaKeys } from '#contracts/__tests__/schema-keys';
import { SECRET_NAME_PATTERN } from '#contracts/connections';
import {
  COMPARE_FILES_MAX,
  COMPARISON_STATUSES,
  PULLS_TO_TEST_MAX,
  PullDetailSchema,
  REVIEW_METHODS,
  ReviewSessionSchema,
  ReviewSignOffDataSchema,
  ReviewStepSchema,
  SessionComparisonSchema,
  SUBMIT_WARNINGS,
  verdictBlocks,
  type ReviewStep,
} from '../index';

// Review Phase 2 plan §6.1 and §6.2: re-testing on new commits, base changes and withdrawing a check, the pull
// request's checkboxes, and Home's list. Old sessions' steps parse with the new fields' defaults.

const repository = { host: 'github.com', owner: 'acme', name: 'shop' };
const sha = 'a'.repeat(40);
const head = 'b'.repeat(40);
const params = <M extends keyof typeof REVIEW_METHODS>(name: M) => CORE_METHODS[name].params;
const results = <M extends keyof typeof REVIEW_METHODS>(name: M) => CORE_METHODS[name].result;

const phase1Step = {
  id: 'refunds',
  title: 'Refund two orders',
  detail: null,
  paths: [],
  addedByTester: false,
};
const step = (patch: Partial<ReviewStep> = {}): ReviewStep => ({
  ...ReviewStepSchema.parse({ ...phase1Step, result: null, note: '' }),
  ...patch,
});

const session = {
  id: 's2',
  repository,
  number: 128,
  title: 'Add bulk refunds',
  author: 'ana-dev',
  mine: false,
  baseRef: 'main',
  currentBaseRef: 'main',
  testedSha: head,
  headSha: head,
  checklist: { kind: 'file', id: 'smoke', name: 'Smoke test', check: 'QA', source: { ref: 'main', sha } },
  steps: [step({ result: 'pass', previous: { sha, result: 'pass', note: '' } })],
  target: { kind: 'none' },
  environment: { os: 'macOS 26', browser: null },
  projectId: null,
  environmentKey: null,
  state: 'open',
  submissions: [],
  updatedFrom: { sessionId: 's1', sha, comparison: 'ahead' },
  createdAt: '2026-10-24T10:00:00.000Z',
  updatedAt: '2026-10-24T10:00:00.000Z',
};

describe('steps and sessions in Phase 2 (plan §6.1)', () => {
  it("gives a Phase 1 step the new fields' defaults", () => {
    expect(ReviewStepSchema.parse({ ...phase1Step, result: 'pass', note: '' })).toEqual({
      ...phase1Step,
      fromPullRequest: false,
      retest: false,
      previous: null,
      evidence: 0,
      roles: [],
      captures: 0,
      result: 'pass',
      note: '',
    });
  });

  it('marks a step to re-test with the result it had at the older commit', () => {
    const retest = step({ retest: true, previous: { sha, result: 'fail', note: 'Second order stays paid' } });
    expect(ReviewStepSchema.parse(retest)).toEqual(retest);
    expect(
      ReviewStepSchema.safeParse({ ...retest, previous: { sha: 'main', result: 'pass', note: '' } }).success,
    ).toBe(false);
    expect(ReviewStepSchema.safeParse({ ...retest, previous: { sha, result: null, note: '' } }).success).toBe(
      false,
    );
    expect(ReviewStepSchema.safeParse({ ...retest, evidence: 51 }).success).toBe(false);
  });

  it('records the base as it is now and the session it was updated from', () => {
    expect(ReviewSessionSchema.parse(session)).toEqual({ ...session, mode: 'qa', explore: null });
    expect(ReviewSessionSchema.safeParse({ ...session, currentBaseRef: '..' }).success).toBe(false);
    expect(
      ReviewSessionSchema.safeParse({
        ...session,
        updatedFrom: { sessionId: 's1', sha, comparison: 'maybe' },
      }).success,
    ).toBe(false);
    expect(ReviewSessionSchema.parse({ ...session, updatedFrom: null }).updatedFrom).toBeNull();
  });

  it('blocks Approve when the pull request now targets another base', () => {
    const steps = [step({ result: 'pass' })];
    expect(verdictBlocks({ mine: false, steps, baseRef: 'release', currentBaseRef: 'main' })).toEqual({
      approve: 'baseChanged',
      requestChanges: null,
      comment: null,
    });
    expect(verdictBlocks({ mine: false, steps, baseRef: 'main', currentBaseRef: 'main' }).approve).toBeNull();
    // A Phase 1 caller that passes no bases sees no change.
    expect(verdictBlocks({ mine: false, steps }).approve).toBeNull();
    // Your own pull request still offers only Comment only.
    expect(verdictBlocks({ mine: true, steps, baseRef: 'release', currentBaseRef: 'main' }).approve).toBe(
      'ownPullRequest',
    );
  });

  it('warns about a changed base and about carried results', () => {
    expect(SUBMIT_WARNINGS).toContain('baseChanged');
    expect(SUBMIT_WARNINGS).toContain('carriedSteps');
  });

  it('records the base and the carried count on the timeline, both optional', () => {
    const data = {
      repository,
      number: 128,
      sha,
      verdict: 'approve',
      passed: 7,
      failed: 0,
      blocked: 0,
      na: 0,
      checkName: 'QA',
      reviewUrl: null,
    };
    expect(ReviewSignOffDataSchema.parse(data)).toEqual(data);
    expect(ReviewSignOffDataSchema.parse({ ...data, baseRef: 'main', carried: 5 })).toMatchObject({
      baseRef: 'main',
      carried: 5,
    });
    expect(ReviewSignOffDataSchema.safeParse({ ...data, carried: -1 }).success).toBe(false);
  });
});

describe('re-testing on new commits (plan §3.1)', () => {
  const comparison = {
    testedSha: sha,
    headSha: head,
    status: 'ahead',
    aheadBy: 3,
    files: ['app/Refunds/Totals.php', 'resources/views/refunds/index.blade.php'],
    truncated: false,
    baseChanged: false,
    retest: ['refunds'],
  };

  it('compares the tested commit with the head, and names the steps to re-test', () => {
    expect(COMPARISON_STATUSES).toEqual(['ahead', 'behind', 'diverged', 'identical', 'unknown']);
    expect(SessionComparisonSchema.parse(comparison)).toEqual(comparison);
    expect(
      results('review.sessions.compare').parse({ ...comparison, status: 'unknown', aheadBy: null }),
    ).toMatchObject({
      status: 'unknown',
    });
    const ok = (patch: object) => SessionComparisonSchema.safeParse({ ...comparison, ...patch }).success;
    expect(ok({ files: Array(COMPARE_FILES_MAX).fill('a.php') })).toBe(true);
    expect(ok({ files: Array(COMPARE_FILES_MAX + 1).fill('a.php') })).toBe(false);
    expect(ok({ files: ['x'.repeat(1025)] })).toBe(false);
    expect(ok({ files: ['app/a\u0000.php'] })).toBe(false);
    expect(ok({ files: ['app/a\n.php'] })).toBe(false);
    expect(ok({ retest: ['Not An Id'] })).toBe(false);
    expect(ok({ aheadBy: -1 })).toBe(false);
  });

  it('updates a session to the head, and withdraws a check after a retarget', () => {
    expect(params('review.sessions.compare').safeParse({ sessionId: 's1' }).success).toBe(true);
    expect(params('review.sessions.updateHead').safeParse({ sessionId: 's1' }).success).toBe(true);
    expect(params('review.sessions.updateHead').safeParse({ sessionId: 's1', head }).success).toBe(false);
    expect(params('review.withdraw.preview').safeParse({ sessionId: 's1' }).success).toBe(true);
    const post = params('review.withdraw.post');
    expect(post.safeParse({ sessionId: 's1', previewHash: 'c'.repeat(64) }).success).toBe(true);
    expect(post.safeParse({ sessionId: 's1' }).success).toBe(false);
    expect(post.safeParse({ sessionId: 's1', previewHash: 'nope' }).success).toBe(false);
  });

  it('withdraws with a failure record only: never a success or a neutral one', () => {
    const preview = results('review.withdraw.preview');
    const checkRun = {
      kind: 'checkRun',
      name: 'QA',
      conclusion: 'failure',
      title: 'Base changed: test again',
      summary: 'This was signed off for main at aaaaaaa.',
    };
    expect(preview.safeParse({ previewHash: 'c'.repeat(64), sha: head, record: checkRun }).success).toBe(
      true,
    );
    const status = {
      kind: 'status',
      context: 'QA',
      state: 'failure',
      description: 'Base changed: test again',
    };
    expect(preview.safeParse({ previewHash: 'c'.repeat(64), sha: head, record: status }).success).toBe(true);
    for (const record of [
      { ...checkRun, conclusion: 'success' },
      { ...checkRun, conclusion: 'neutral' },
      { ...status, state: 'success' },
      { kind: 'none' },
    ])
      expect(preview.safeParse({ previewHash: 'c'.repeat(64), sha: head, record }).success).toBe(false);
    const posted = results('review.withdraw.post');
    expect(posted.safeParse({ record: { kind: 'checkRun', id: '9', url: null } }).success).toBe(true);
  });
});

describe("the pull request's checkboxes and Home's list (plan §3.6, §3.8)", () => {
  it('starts with the checkboxes by default, and lists them on the detail', () => {
    const start = params('review.sessions.start');
    const base = { repository, number: 128, checklist: { kind: 'builtIn' } };
    expect(start.safeParse({ ...base, pullSteps: false }).success).toBe(true);
    expect(start.safeParse(base).success).toBe(true);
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
      body: '- [ ] Refunds',
      commits: 4,
      changedFiles: 9,
    };
    expect(PullDetailSchema.parse(detail).checkboxes).toEqual([]);
    expect(PullDetailSchema.safeParse({ ...detail, checkboxes: Array(51).fill('Step') }).success).toBe(false);
    expect(PullDetailSchema.safeParse({ ...detail, checkboxes: ['x'.repeat(201)] }).success).toBe(false);
  });

  it('lists pull requests to test across repositories, with why', () => {
    const item = {
      repository,
      number: 128,
      title: 'Add bulk refunds',
      url: 'https://github.com/acme/shop/pull/128',
      reason: 'newCommits',
      updatedAt: '2026-10-24T10:00:00.000Z',
      testedSha: sha,
      headSha: head,
    };
    const toTest = results('review.pulls.toTest');
    expect(toTest.parse({ items: [item], truncated: false, unreachable: ['github.acme.internal'] })).toEqual({
      items: [item],
      truncated: false,
      unreachable: ['github.acme.internal'],
    });
    expect(
      toTest.safeParse({ items: Array(PULLS_TO_TEST_MAX + 1).fill(item), truncated: true, unreachable: [] })
        .success,
    ).toBe(false);
    expect(
      toTest.safeParse({ items: [{ ...item, reason: 'assigned' }], truncated: false, unreachable: [] })
        .success,
    ).toBe(false);
    expect(params('review.pulls.toTest').safeParse(undefined).success).toBe(true);
  });
});

describe('secrets (plan §4.2)', () => {
  // The token stays in the accounts service: no review.* method takes a secret-looking key.
  it('takes no secret-looking key in any review.* params', () => {
    const secretKeys = Object.entries(REVIEW_METHODS).flatMap(([name, spec]) =>
      schemaKeys(spec.params)
        .filter((path) => SECRET_NAME_PATTERN.test(path.split('.').at(-1) ?? ''))
        .map((path) => `${name}: ${path}`),
    );
    expect(secretKeys).toEqual([]);
  });
});
