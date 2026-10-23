import type { TimelineEvent } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { harness, projectData, sha, shop, type Harness } from './fakes';

// Review design §3.6: a sign-off of a session started with a Project lands on that Project's timeline as
// `reviewSignOff`, `ok` when everything was posted and `failed` when it stopped part way.

function project(h: Harness): string {
  return h.store.projects.insert({
    rootPath: '/work/shop',
    data: projectData(),
  }).id;
}

async function signOff(h: Harness, projectId?: string) {
  const session = await h.service.sessions.start(
    { repository: shop, number: 128, checklist: { kind: 'builtIn' }, projectId, environmentKey: 'local' },
    h.signal,
  );
  session.steps.forEach((step, i) =>
    h.service.sessions.setStep({ sessionId: session.id, stepId: step.id, result: i === 0 ? 'na' : 'pass' }),
  );
  const shown = await h.service.submit.preview(
    { sessionId: session.id, verdict: 'approve', summary: '' },
    h.signal,
  );
  return h.service.submit.post({ sessionId: session.id, previewHash: shown.previewHash }, h.signal);
}

const appended = (h: Harness): TimelineEvent[] =>
  h.events
    .filter((e) => e.event === 'timeline.appended')
    .map((e) => (e.payload as { event: TimelineEvent }).event);

describe('the reviewSignOff timeline event', () => {
  it("records a sign-off on the session's Project", async () => {
    const h = harness();
    const projectId = project(h);
    const submission = await signOff(h, projectId);
    expect(appended(h)).toEqual([
      expect.objectContaining({
        projectId,
        environmentKey: 'local',
        applet: 'review',
        kind: 'reviewSignOff',
        outcome: 'ok',
        summary: 'Approved acme/shop#128@aaaaaaa · 4 of 5 passed · 1 N/A',
        targetRef: 'acme/shop#128@aaaaaaa',
        data: {
          repository: shop,
          number: 128,
          sha: sha('a'),
          verdict: 'approve',
          passed: 4,
          failed: 0,
          blocked: 0,
          na: 1,
          checkName: 'QA',
          reviewUrl: submission.review?.url,
          // Review Phase 2 plan §3.2: the base it was signed off against, and the results Update carried.
          baseRef: 'main',
          carried: 0,
        },
      }),
    ]);
  });

  it('records a partial sign-off as failed', async () => {
    const h = harness();
    const projectId = project(h);
    h.github.failNext('upsertComment', { code: 'TIMEOUT', message: 'Timed out', retryable: true });
    await signOff(h, projectId);
    expect(appended(h).map((e) => e.outcome)).toEqual(['failed']);
  });

  it('records nothing without a Project, and never fails a sign-off over the timeline', async () => {
    const h = harness();
    await signOff(h);
    expect(appended(h)).toEqual([]);

    const other = harness();
    const projectId = project(other);
    const session = await other.service.sessions.start(
      { repository: shop, number: 128, checklist: { kind: 'builtIn' }, projectId },
      other.signal,
    );
    for (const step of session.steps)
      other.service.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
    const shown = await other.service.submit.preview(
      { sessionId: session.id, verdict: 'approve', summary: '' },
      other.signal,
    );
    // The memory store keeps the session (its projectId becomes null), as SQLite's ON DELETE SET NULL does.
    other.store.projects.remove(projectId);
    const posted = await other.service.submit.post(
      { sessionId: session.id, previewHash: shown.previewHash },
      other.signal,
    );
    expect(posted.state).toBe('posted');
    expect(appended(other)).toEqual([]);
  });
});
