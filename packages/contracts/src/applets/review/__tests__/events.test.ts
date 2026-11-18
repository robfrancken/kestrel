import { describe, expect, it } from 'vitest';

import { CORE_EVENTS } from '#contracts/events';
import {
  REVIEW_EVENTS,
  ReviewSignOffDataSchema,
  SignOffPreviewRequiredDataSchema,
  SubmitPreviewSchema,
} from '../index';

// Review design §3.5 and §3.6: the session event, the preview's shape, and the sign-off's timeline data.

const sha = 'c'.repeat(40);

describe('review events and records (review design §3.6)', () => {
  it('broadcasts session changes so two windows stay in step', () => {
    expect(Object.keys(REVIEW_EVENTS)).toEqual([
      'review.sessions.changed',
      'review.browser.changed',
      'review.findings.changed',
    ]);
    const changed = CORE_EVENTS['review.sessions.changed'];
    expect(changed.routing).toBe('broadcast');
    for (const reason of ['created', 'updated', 'removed', 'submitted', 'superseded'])
      expect(changed.payload.safeParse({ sessionId: 's1', reason }).success, reason).toBe(true);
    expect(changed.payload.safeParse({ sessionId: 's1', reason: 'posted' }).success).toBe(false);
  });

  it('previews a check run, a commit status or no record, with known warnings only', () => {
    const preview = {
      previewHash: 'd'.repeat(64),
      testedSha: sha,
      headSha: sha,
      review: { event: 'APPROVE', body: 'Tested ccccccc · 2 of 2 passed' },
      record: {
        kind: 'checkRun',
        name: 'QA',
        conclusion: 'success',
        title: '2 of 2 passed',
        summary: '| Step |',
      },
      comment: { mode: 'create', body: '<!-- suite:review-summary -->' },
      warnings: ['noWriteAccess'],
    };
    expect(SubmitPreviewSchema.safeParse(preview).success).toBe(true);
    const status = { kind: 'status', context: 'QA', state: 'failure', description: '1 of 2 failed' };
    expect(SubmitPreviewSchema.safeParse({ ...preview, record: status }).success).toBe(true);
    expect(SubmitPreviewSchema.safeParse({ ...preview, record: { kind: 'none' } }).success).toBe(true);
    expect(
      SubmitPreviewSchema.safeParse({ ...preview, record: { ...status, state: 'neutral' } }).success,
    ).toBe(false);
    expect(SubmitPreviewSchema.safeParse({ ...preview, warnings: ['autoApproved'] }).success).toBe(false);
    expect(
      SubmitPreviewSchema.safeParse({ ...preview, review: { event: 'APPROVE', body: 'x'.repeat(60_001) } })
        .success,
    ).toBe(false);
  });

  it('refuses a stale preview as missing, expired or mismatched', () => {
    for (const reason of ['missing', 'expired', 'mismatch'])
      expect(SignOffPreviewRequiredDataSchema.safeParse({ reason }).success, reason).toBe(true);
    expect(SignOffPreviewRequiredDataSchema.safeParse({ reason: 'stale' }).success).toBe(false);
  });

  it("records a sign-off's counts and links on the timeline, never a credential", () => {
    const data = {
      repository: { host: 'github.com', owner: 'acme', name: 'shop' },
      number: 128,
      sha,
      verdict: 'approve',
      passed: 6,
      failed: 0,
      blocked: 0,
      na: 1,
      checkName: 'QA',
      reviewUrl: 'https://github.com/acme/shop/pull/128#pullrequestreview-1',
    };
    expect(ReviewSignOffDataSchema.parse({ ...data, token: 'ghu_x' })).toEqual(data);
  });
});
