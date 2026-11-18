import { FINDING_REQUESTS_MAX, FINDINGS_PER_SESSION_MAX, ReviewFindingSchema } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { ownRecords } from '#mock-core/applets/review/findings';
import { routerVisit } from '#mock-core/fixtures/capture';
import { reviewScenario, sessionOf } from './helpers';

// Findings in the mock (WP 14.14a, 2.35.0): filed from a step with its screenshot, the review window's capture and,
// while the session tracks database changes on a branch site, the seeded step diff; previewed and posted as a comment
// or an issue, bound to the preview's hash; counts and links only in what is posted.

let close: (() => void) | null = null;
afterEach(() => close?.());

async function captured() {
  const ctx = reviewScenario();
  close = ctx.close;
  const { core } = ctx;
  const session = await sessionOf(core, 131);
  await core.review.sessions.update({
    sessionId: session.id,
    patch: { target: { kind: 'url', url: 'http://pr-131.shop.localhost:8180/orders?page=2' } },
  });
  const window = await core.review.browser.open({ sessionId: session.id });
  const { evidence, capture } = await core.review.browser.capture({
    browserId: window.id,
    stepId: 'refunds',
  });
  return { core, session, evidence, capture };
}

describe('findings in the mock', () => {
  it('files a finding from a step with its screenshot and capture, and lists it by its counts', async () => {
    const { core, session, evidence, capture } = await captured();
    const finding = await core.review.findings.create({
      sessionId: session.id,
      stepId: 'refunds',
      title: 'Refunding two orders fails with a 500',
    });
    expect(ReviewFindingSchema.safeParse(finding).success).toBe(true);
    expect(finding).toMatchObject({
      sessionId: session.id,
      stepId: 'refunds',
      sha: session.testedSha,
      evidenceId: evidence.id,
      captureId: capture.id,
      description: '',
      url: 'http://pr-131.shop.localhost:8180/orders?page=…',
      diff: null,
      // A URL target has no branch database to track.
      diffState: 'noDatabase',
      posted: [],
    });
    const [listed] = await core.review.findings.list({ sessionId: session.id });
    expect(listed).toMatchObject({ id: finding.id, screenshot: true, capture: true, title: finding.title });
    expect(listed).not.toHaveProperty('requests');
    expect(await core.review.findings.get({ findingId: finding.id })).toEqual(finding);
  });

  it('previews a comment or an issue, and posts exactly what was previewed', async () => {
    const { core, session } = await captured();
    const finding = await core.review.findings.create({
      sessionId: session.id,
      stepId: 'refunds',
      title: 'Refunding two orders fails',
      description: '@ana see ![x](https://evil.example/x.png)',
    });
    const comment = await core.review.findings.preview({ findingId: finding.id, as: 'comment' });
    // #131's head moved past the commit the session tested.
    expect(comment).toMatchObject({ as: 'comment', title: null, warnings: ['headMoved'] });
    expect(comment.body).toContain('Refunding two orders fails');
    expect(comment.body).not.toContain('![x](');

    const issue = await core.review.findings.preview({ findingId: finding.id, as: 'issue' });
    expect(issue).toMatchObject({ as: 'issue', title: 'Refunding two orders fails' });
    expect(issue.warnings).toContain('issuesPermission');

    // The comment's preview was replaced by the issue's: its hash no longer posts.
    await expect(
      core.review.findings.post({ findingId: finding.id, previewHash: comment.previewHash }),
    ).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'missing' } });
    const posted = await core.review.findings.post({ findingId: finding.id, previewHash: issue.previewHash });
    expect(posted).toMatchObject({
      as: 'issue',
      url: expect.stringMatching(/^https:\/\/github\.com\/acme\/shop\/issues\/\d+$/) as string,
    });
    const again = await core.review.findings.preview({ findingId: finding.id, as: 'comment' });
    expect(again.warnings).toContain('alreadyPosted');
    expect((await core.review.findings.get({ findingId: finding.id })).posted).toEqual([
      expect.objectContaining({ as: 'issue', url: posted.url }),
    ]);
  });

  it('tracks database changes only on a branch site, and bundles the step diff once a step began', async () => {
    const { core, session } = await captured();
    expect(await core.review.findings.tracking({ sessionId: session.id })).toMatchObject({
      available: false,
      on: false,
    });
    await expect(core.review.findings.track({ sessionId: session.id, on: true })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notTrackable' },
    });
    await core.review.sessions.update({
      sessionId: session.id,
      patch: { target: { kind: 'site', branch: 'pr-131', siteId: null } },
    });
    const tracking = await core.review.findings.tracking({ sessionId: session.id });
    expect(tracking).toMatchObject({ available: true, on: true });
    expect(tracking.estimateBytes).toBeGreaterThan(0);
    // WP 14.14b: the step's snapshot runs as a job the window follows, then it is ready; once more, nothing new.
    const finished = new Promise<{ jobId: string; status: string }>((resolve) => {
      const off = core.on('job.finished', (payload) => {
        off();
        resolve(payload);
      });
    });
    const started = await core.review.findings.stepStarted({ sessionId: session.id, stepId: 'refunds' });
    expect(started.step).toMatchObject({ stepId: 'refunds', state: 'snapshotting' });
    expect(started.step?.jobId).toMatch(/\S/);
    expect(await finished).toMatchObject({ jobId: started.step?.jobId, status: 'ok' });
    expect(
      (await core.review.findings.stepStarted({ sessionId: session.id, stepId: 'refunds' })).step,
    ).toMatchObject({ stepId: 'refunds', state: 'ready', jobId: null });
    const finding = await core.review.findings.create({
      sessionId: session.id,
      stepId: 'refunds',
      title: 'The refund row stays pending',
    });
    expect(finding.diffState).toBe('ready');
    expect(finding.diff?.tables.length).toBeGreaterThan(0);
  });

  it('files a step whose snapshot was cancelled without its diff', async () => {
    const { core, session } = await captured();
    await core.review.sessions.update({
      sessionId: session.id,
      patch: { target: { kind: 'site', branch: 'pr-131', siteId: null } },
    });
    const started = await core.review.findings.stepStarted({ sessionId: session.id, stepId: 'refunds' });
    await core.jobs.cancel({ jobId: started.step!.jobId! });
    expect((await core.review.findings.tracking({ sessionId: session.id })).step).toMatchObject({
      state: 'failed',
      jobId: null,
    });
    const finding = await core.review.findings.create({
      sessionId: session.id,
      stepId: 'refunds',
      title: 'The refund row stays pending',
    });
    expect(finding).toMatchObject({ diffState: 'failed', diff: null });
  });

  it('uses up the preview of a post that failed after its request went out', async () => {
    const { core, session } = await captured();
    const finding = await core.review.findings.create({
      sessionId: session.id,
      stepId: 'refunds',
      title: 'fail-post: the totals',
    });
    const { previewHash } = await core.review.findings.preview({ findingId: finding.id, as: 'comment' });
    await expect(core.review.findings.post({ findingId: finding.id, previewHash })).rejects.toMatchObject({
      code: 'TIMEOUT',
    });
    await expect(core.review.findings.post({ findingId: finding.id, previewHash })).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
  });

  it('refuses past the session’s cap, and forgets a removed finding', async () => {
    const { core, session } = await captured();
    const ids: string[] = [];
    for (let n = 0; n < FINDINGS_PER_SESSION_MAX; n++)
      ids.push(
        (
          await core.review.findings.create({
            sessionId: session.id,
            stepId: 'refunds',
            title: `Finding ${n}`,
          })
        ).id,
      );
    await expect(
      core.review.findings.create({ sessionId: session.id, stepId: 'refunds', title: 'One more' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'tooMany' } });
    await core.review.findings.remove({ findingId: ids[0]! });
    await expect(core.review.findings.get({ findingId: ids[0]! })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(
      core.review.findings.create({ sessionId: session.id, stepId: 'nope', title: 'x' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('goes with its session', async () => {
    const { core, session } = await captured();
    const finding = await core.review.findings.create({
      sessionId: session.id,
      stepId: 'refunds',
      title: 'x',
    });
    await core.review.sessions.remove({ sessionId: session.id });
    await expect(core.review.findings.get({ findingId: finding.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('keeps only its own site’s records, at most 200, counting the rest', () => {
    const visit = (siteId: string) =>
      routerVisit({ siteId, host: 'shop.localhost', id: (at) => `r_${at}`, at: (secondsAgo) => secondsAgo });
    const [one] = visit('site-1');
    const [other] = visit('site-2');
    const records = [...Array.from({ length: FINDING_REQUESTS_MAX + 3 }, () => one!), other!];
    const kept = ownRecords(records, 'site-1');
    expect(kept.requests).toHaveLength(FINDING_REQUESTS_MAX);
    expect(kept.omitted).toBe(3);
    expect(kept.requests.every((request) => request.siteId === 'site-1')).toBe(true);
    expect(ownRecords(records, null)).toEqual({ requests: [], omitted: 0 });
  });
});
