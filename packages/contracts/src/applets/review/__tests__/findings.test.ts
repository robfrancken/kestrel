import { describe, expect, it } from 'vitest';

import { CORE_EVENTS } from '#contracts/events';
import { handoffSpec } from '#contracts/handoffs';
import { CORE_METHODS } from '#contracts/methods';
import { CAPTURE_REDACTED, type CapturedRequest } from '#contracts/capture';
import type { RowsDiff } from '#contracts/snapshots';
import { CONTRACT_VERSION } from '#contracts/version';
import {
  FINDING_DESCRIPTION_MAX,
  FINDING_ID_PATTERN,
  FINDING_ISSUE_TITLE_MAX,
  FINDING_MAX_BYTES,
  FINDING_POST_WARNINGS,
  FINDING_REFUSALS,
  FINDING_REQUESTS_MAX,
  FINDING_TARGETS,
  FINDING_TITLE_MAX,
  FINDINGS_PER_SESSION_MAX,
  FindingPreviewSchema,
  FindingTrackingSchema,
  POSTED_BODY_MAX,
  REVIEW_METHODS,
  ReviewFindingSchema,
  ReviewFindingSummarySchema,
  type ReviewFinding,
} from '../index';

// Capture and snapshot design §8.3, §14, §16.3 and review design 14.14 (2.35.0, WP 14.14a): findings with server-side
// evidence. A finding bundles one step's screenshot, the review window's capture, the site's own records of the step's
// requests (CaptureApi.forFinding, redacted) and the step's database diff, kept as a copy. It posts as a comment or an
// issue only after a preview whose hash the post must name, as a sign-off does; review.openFinding is final and off the
// link allowlist.

const FINDING_ID = '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e6f';
const SESSION_ID = '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e70';
const SHA = '3f2a1c0'.padEnd(40, '0');
const HASH = 'a'.repeat(64);

const request: CapturedRequest = {
  requestId: 'r_0192f3a47b2c7d4e8f901a2b3c4d5e6f',
  siteId: 'site-1',
  via: 'router',
  method: 'POST',
  path: '/refunds',
  status: 500,
  startedAt: '2026-10-28T09:15:31.000Z',
  ms: 182,
  asset: false,
  app: true,
  counts: { queries: 0, slow: 0, logs: 0, errors: 1, mail: 0, jobs: 0 },
  visitor: null,
  query: [],
  request: { headers: [['cookie', CAPTURE_REDACTED]], body: null },
  response: { headers: [['content-type', 'text/html']], body: null },
  route: null,
  queries: [],
  logs: [],
  exceptions: [],
  mail: [],
  jobs: [],
  approximate: false,
  truncated: { body: false, queries: false, logs: false },
};

const diff: RowsDiff = {
  id: '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e71',
  tables: [
    {
      name: 'refunds',
      inserted: [{ id: 7, amount: 10 }],
      updated: [],
      deleted: [],
      omitted: 0,
      keyless: false,
    },
  ],
  omittedTables: 0,
};

const finding: ReviewFinding = {
  id: FINDING_ID,
  sessionId: SESSION_ID,
  stepId: 'refunds',
  sha: SHA,
  title: 'Refunding two orders fails with a 500',
  description: 'The second refund throws.',
  url: 'http://pr-128.shop.localhost:8180/refunds?id=…',
  evidenceId: '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e72',
  captureId: '0192f3a4-7b2c-7d4e-8f90-1a2b3c4d5e73',
  siteId: 'site-1',
  requests: [request],
  requestsOmitted: 0,
  requestsInvalid: 0,
  diff,
  diffState: 'ready',
  posted: [],
  createdAt: '2026-10-28T09:16:00.000Z',
};

describe('review.findings.* (WP 14.14a, 2.35.0)', () => {
  it('takes 2.35.0, and every findings method is the review applet’s, implemented in 14.14', () => {
    expect(CONTRACT_VERSION).toBe('2.35.0');
    const names = Object.keys(REVIEW_METHODS).filter((name) => name.startsWith('review.findings.'));
    expect(names.sort()).toEqual([
      'review.findings.create',
      'review.findings.get',
      'review.findings.list',
      'review.findings.post',
      'review.findings.preview',
      'review.findings.remove',
      'review.findings.stepStarted',
      'review.findings.track',
      'review.findings.tracking',
    ]);
    for (const name of names) {
      expect(CORE_METHODS[name as keyof typeof CORE_METHODS], name).toBeDefined();
      expect(REVIEW_METHODS[name as keyof typeof REVIEW_METHODS].impl, name).toBe('14.14');
    }
    expect(CORE_EVENTS['review.findings.changed'].routing).toBe('broadcast');
  });

  it('bounds every param, and takes ids by pattern', () => {
    const create = REVIEW_METHODS['review.findings.create'].params;
    const valid = { sessionId: SESSION_ID, stepId: 'refunds', title: 'It fails' };
    expect(create.safeParse(valid).success).toBe(true);
    expect(create.safeParse({ ...valid, description: 'x'.repeat(FINDING_DESCRIPTION_MAX) }).success).toBe(
      true,
    );
    expect(
      create.safeParse({ ...valid, evidenceId: finding.evidenceId, captureId: finding.captureId }).success,
    ).toBe(true);
    for (const bad of [
      { ...valid, title: '' },
      { ...valid, title: ' ' },
      { ...valid, title: 'x'.repeat(FINDING_TITLE_MAX + 1) },
      { ...valid, title: 'two\nlines' },
      { ...valid, description: 'x'.repeat(FINDING_DESCRIPTION_MAX + 1) },
      { ...valid, stepId: '../refunds' },
      { ...valid, sessionId: '' },
      { ...valid, sessionId: 'x'.repeat(257) },
      { ...valid, evidenceId: '' },
      { ...valid, captureId: 'x'.repeat(257) },
      // Screenshots and captures have UUIDv7 ids, as every id the core persists.
      { ...valid, evidenceId: 'e1' },
      { ...valid, captureId: FINDING_ID.toUpperCase() },
      { ...valid, extra: true },
    ])
      expect(create.safeParse(bad).success, JSON.stringify(bad).slice(0, 80)).toBe(false);

    const byFinding = REVIEW_METHODS['review.findings.get'].params;
    expect(byFinding.safeParse({ findingId: FINDING_ID }).success).toBe(true);
    for (const findingId of ['', '../x', FINDING_ID.toUpperCase(), 'f_1', `${FINDING_ID}x`])
      expect(byFinding.safeParse({ findingId }).success, findingId).toBe(false);
    expect(FINDING_ID_PATTERN.test(FINDING_ID)).toBe(true);
    for (const name of ['review.findings.remove', 'review.findings.get'] as const)
      expect(REVIEW_METHODS[name].params.safeParse({ findingId: '../x' }).success, name).toBe(false);

    const preview = REVIEW_METHODS['review.findings.preview'].params;
    for (const as of FINDING_TARGETS)
      expect(preview.safeParse({ findingId: FINDING_ID, as }).success).toBe(true);
    expect(preview.safeParse({ findingId: FINDING_ID, as: 'review' }).success).toBe(false);

    const post = REVIEW_METHODS['review.findings.post'].params;
    expect(post.safeParse({ findingId: FINDING_ID, previewHash: HASH }).success).toBe(true);
    expect(post.safeParse({ findingId: FINDING_ID, previewHash: 'x' }).success).toBe(false);
    // The post names the preview's hash, nothing it could change: no body, no title, no target.
    expect(post.safeParse({ findingId: FINDING_ID, previewHash: HASH, body: 'x' }).success).toBe(false);

    const track = REVIEW_METHODS['review.findings.track'].params;
    expect(track.safeParse({ sessionId: SESSION_ID, on: true }).success).toBe(true);
    expect(track.safeParse({ sessionId: SESSION_ID, on: 'yes' }).success).toBe(false);
    const started = REVIEW_METHODS['review.findings.stepStarted'].params;
    expect(started.safeParse({ sessionId: SESSION_ID, stepId: 'refunds' }).success).toBe(true);
    expect(started.safeParse({ sessionId: SESSION_ID, stepId: 'Refunds!' }).success).toBe(false);
  });

  it('bundles the step’s evidence, redacted and bounded, with what was left out counted', () => {
    expect(ReviewFindingSchema.parse(finding)).toEqual(finding);
    expect(ReviewFindingSchema.safeParse({ ...finding, diff: null, diffState: 'notTracked' }).success).toBe(
      true,
    );
    expect(
      ReviewFindingSchema.safeParse({
        ...finding,
        requests: Array.from({ length: FINDING_REQUESTS_MAX + 1 }, () => request),
      }).success,
    ).toBe(false);
    // A record whose cookie reached it unredacted is never part of a finding (CapturedRequestSchema's refine).
    const leaked = { ...request, request: { headers: [['cookie', 'session=abc']], body: null } };
    expect(ReviewFindingSchema.safeParse({ ...finding, requests: [leaked] }).success).toBe(false);
    expect(ReviewFindingSchema.safeParse({ ...finding, url: 'file:///etc/passwd' }).success).toBe(false);
    expect(ReviewFindingSchema.safeParse({ ...finding, requestsInvalid: -1 }).success).toBe(false);
    expect(ReviewFindingSchema.safeParse({ ...finding, diffState: 'whatever' }).success).toBe(false);
    expect(ReviewFindingSchema.safeParse({ ...finding, evidenceId: 'e1' }).success).toBe(false);
    expect(ReviewFindingSchema.safeParse({ ...finding, captureId: 'c1' }).success).toBe(false);
  });

  it('has a diff exactly when it is ready, and only records of its own site', () => {
    for (const diffState of ['notTracked', 'noDatabase', 'failed'] as const) {
      expect(ReviewFindingSchema.safeParse({ ...finding, diff: null, diffState }).success, diffState).toBe(
        true,
      );
      expect(ReviewFindingSchema.safeParse({ ...finding, diffState }).success, diffState).toBe(false);
    }
    expect(ReviewFindingSchema.safeParse({ ...finding, diff: null }).success).toBe(false);

    expect(
      ReviewFindingSchema.safeParse({ ...finding, requests: [request, { ...request, siteId: 'site-2' }] })
        .success,
    ).toBe(false);
    expect(ReviewFindingSchema.safeParse({ ...finding, siteId: null }).success).toBe(false);
    expect(ReviewFindingSchema.safeParse({ ...finding, siteId: null, requests: [] }).success).toBe(true);
  });

  it('caps the whole bundle’s JSON', () => {
    const body = { type: 'text/plain', bytes: 1_000_000, text: 'x'.repeat(1_000_000), truncated: true };
    const heavy = { ...request, request: { headers: [], body } };
    const count = Math.ceil(FINDING_MAX_BYTES / 1_000_000) + 1;
    expect(count).toBeLessThanOrEqual(FINDING_REQUESTS_MAX);
    expect(
      ReviewFindingSchema.safeParse({ ...finding, requests: Array.from({ length: count }, () => heavy) })
        .success,
    ).toBe(false);
  });

  it('lists a summary of counts, never the records themselves', () => {
    const summary = {
      id: FINDING_ID,
      sessionId: SESSION_ID,
      stepId: 'refunds',
      sha: SHA,
      title: finding.title,
      counts: { requests: 1, queries: 0, exceptions: 0, logs: 0, mail: 0, jobs: 0, tables: 1, rows: 1 },
      screenshot: true,
      capture: true,
      posted: [],
      createdAt: finding.createdAt,
    };
    expect(ReviewFindingSummarySchema.parse(summary)).toEqual(summary);
    expect(Object.keys(ReviewFindingSummarySchema.shape)).not.toContain('requests');
    const list = REVIEW_METHODS['review.findings.list'].result;
    expect(list.safeParse(Array.from({ length: FINDINGS_PER_SESSION_MAX + 1 }, () => summary)).success).toBe(
      false,
    );
  });

  it('previews what a post sends, bounded, with an issue’s title only for an issue', () => {
    const comment = { previewHash: HASH, as: 'comment', title: null, body: 'Finding: …', warnings: [] };
    const issue = {
      ...comment,
      as: 'issue',
      title: 'Refunding two orders fails',
      warnings: ['issuesPermission', 'issuesDisabled'],
    };
    expect(FindingPreviewSchema.parse(comment)).toEqual(comment);
    expect(FindingPreviewSchema.parse(issue)).toEqual(issue);
    expect(FindingPreviewSchema.safeParse({ ...issue, title: null }).success).toBe(false);
    expect(FindingPreviewSchema.safeParse({ ...comment, title: 'x' }).success).toBe(false);
    expect(FindingPreviewSchema.safeParse({ ...issue, title: 'two\nlines' }).success).toBe(false);
    expect(
      FindingPreviewSchema.safeParse({ ...issue, title: 'x'.repeat(FINDING_ISSUE_TITLE_MAX + 1) }).success,
    ).toBe(false);
    expect(
      FindingPreviewSchema.safeParse({ ...comment, body: 'x'.repeat(POSTED_BODY_MAX + 1) }).success,
    ).toBe(false);
    expect(FINDING_POST_WARNINGS).toEqual([
      'issuesPermission',
      'issuesDisabled',
      'alreadyPosted',
      'headMoved',
    ]);
    expect(FINDING_REFUSALS).toEqual(['tooMany', 'superseded', 'notTrackable', 'storageFull']);
    const posted = REVIEW_METHODS['review.findings.post'].result;
    expect(posted.safeParse({ as: 'issue', url: 'https://github.com/acme/shop/issues/9' }).success).toBe(
      true,
    );
    expect(posted.safeParse({ as: 'issue', url: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('says whether the session tracks database changes, with the estimate and the step’s snapshot', () => {
    const tracking = {
      sessionId: SESSION_ID,
      available: true,
      on: true,
      estimateBytes: 12_000_000,
      step: { stepId: 'refunds', state: 'snapshotting', progress: 0.4, jobId: 'job-1' },
    };
    expect(FindingTrackingSchema.parse(tracking)).toEqual(tracking);
    expect(FindingTrackingSchema.safeParse({ ...tracking, step: null, estimateBytes: null }).success).toBe(
      true,
    );
    expect(
      FindingTrackingSchema.safeParse({ ...tracking, step: { ...tracking.step, progress: 2 } }).success,
    ).toBe(false);
    // The snapshot's job, to follow and cancel; none once it finished.
    expect(
      FindingTrackingSchema.safeParse({
        ...tracking,
        step: { ...tracking.step, state: 'ready', jobId: null },
      }).success,
    ).toBe(true);
    expect(
      FindingTrackingSchema.safeParse({ ...tracking, step: { ...tracking.step, jobId: '' } }).success,
    ).toBe(false);
    expect(
      FindingTrackingSchema.safeParse({ ...tracking, step: { ...tracking.step, jobId: undefined } }).success,
    ).toBe(false);
  });

  it('makes review.openFinding final and keeps it off the link allowlist', () => {
    const spec = handoffSpec('review.openFinding');
    expect(spec).toMatchObject({ provisional: false, link: false });
    expect(spec?.payload.safeParse({ findingId: FINDING_ID }).success).toBe(true);
    expect(spec?.payload.safeParse({ findingId: '../x' }).success).toBe(false);
  });
});
