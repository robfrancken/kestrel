import { describe, expect, it } from 'vitest';

import { CORE_METHODS } from '#contracts/methods';
import { APPROVAL_REASONS, ApprovalStatusSchema } from '../index';

// Review Phase 2 plan §3.7 and §6.5: whether the exact commit being deployed was signed off. The release gate's
// provider and review.approvals.forCommit share this answer.

const repository = { host: 'github.com', owner: 'acme', name: 'shop' };
const sha = 'a'.repeat(40);
const head = 'b'.repeat(40);
const approved = {
  repository,
  sha,
  state: 'approved',
  reason: null,
  mode: 'required',
  summary: 'QA: approved by @ana on aaaaaaa (#128, base main), 2 h ago',
  pull: {
    number: 128,
    title: 'Add bulk refunds',
    url: 'https://github.com/acme/shop/pull/128',
    state: 'merged',
    headSha: head,
    baseRef: 'main',
    mergeSha: sha,
  },
  record: {
    kind: 'checkRun',
    name: 'QA',
    conclusion: 'success',
    sha: head,
    base: 'main',
    url: 'https://github.com/acme/shop/runs/1',
    at: '2026-10-24T08:00:00.000Z',
  },
  approvedBy: { login: 'ana', at: '2026-10-24T08:00:00.000Z', url: null },
};

describe('approvals (review Phase 2 plan §3.7)', () => {
  it('names why a state is what it is', () => {
    expect(APPROVAL_REASONS).toEqual([
      'notSignedIn',
      'unreachable',
      'rateLimited',
      'notInstalled',
      'noAppIdentity',
      'noRepository',
      'timeout',
      'headMoved',
      'baseChanged',
      'intermediateCommit',
      'noApproval',
      'rangeUnknown',
      'rangeTooLarge',
      'unreviewedCommits',
    ]);
  });

  it('describes the pull request, its record and its approver', () => {
    expect(ApprovalStatusSchema.parse(approved)).toEqual({ ...approved, range: null });
    const unknown = {
      repository: null,
      sha: null,
      state: 'unknown',
      reason: 'notSignedIn',
      mode: null,
      summary: 'QA: not signed in to github.com',
      pull: null,
      record: null,
      approvedBy: null,
    };
    expect(ApprovalStatusSchema.parse(unknown)).toEqual({ ...unknown, range: null });
  });

  it('keeps the summary to one bounded line, and bounds what GitHub sends', () => {
    const ok = (patch: object) => ApprovalStatusSchema.safeParse({ ...approved, ...patch }).success;
    expect(ok({ summary: 'two\nlines' })).toBe(false);
    expect(ok({ summary: 'x'.repeat(501) })).toBe(false);
    expect(ok({ state: 'maybe' })).toBe(false);
    expect(ok({ mode: 'off' })).toBe(true);
    expect(ok({ pull: { ...approved.pull, title: 'x'.repeat(2000) } })).toBe(false);
    expect(ok({ pull: { ...approved.pull, baseRef: '--x' } })).toBe(false);
    expect(ok({ record: { ...approved.record, base: '..' } })).toBe(false);
    expect(ok({ record: { ...approved.record, conclusion: 'cancelled' } })).toBe(false);
    expect(ok({ approvedBy: { login: 'x'.repeat(101), at: approved.approvedBy.at, url: null } })).toBe(false);
  });

  it('takes a Project or a repository, and a commit or a branch: exactly one of each', () => {
    const params = CORE_METHODS['review.approvals.forCommit'].params;
    const ok = (value: object) => params.safeParse(value).success;
    expect(ok({ projectId: 'p1', sha })).toBe(true);
    expect(ok({ projectId: 'p1', environmentKey: 'production', branch: 'main' })).toBe(true);
    expect(ok({ repository, sha })).toBe(true);
    expect(ok({ sha })).toBe(false);
    expect(ok({ projectId: 'p1', repository, sha })).toBe(false);
    expect(ok({ projectId: 'p1' })).toBe(false);
    expect(ok({ projectId: 'p1', sha, branch: 'main' })).toBe(false);
    expect(ok({ repository, environmentKey: 'production', sha })).toBe(false);
    expect(ok({ projectId: 'p1', sha: 'abc' })).toBe(false);
    expect(ok({ projectId: 'p1', branch: '--upload-pack=x' })).toBe(false);
  });
});
