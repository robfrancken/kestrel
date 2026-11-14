import { describe, expect, it } from 'vitest';

import { harness, sha, shop, type Harness } from './fakes';

// Review Phase 2 plan §3.2: a session remembers the base it was tested against; when the pull request is retargeted,
// Approve waits for Update, the preview warns, and Update reads the new base's checklist and re-tests every step.

const start = (h: Harness) =>
  h.service.sessions.start({ repository: shop, number: 128, checklist: { kind: 'builtIn' } }, h.signal);

const pull128 = (h: Harness) => h.github.pullRequests.find((p) => p.number === 128)!;

async function passed(h: Harness) {
  const session = await start(h);
  for (const step of session.steps)
    h.service.sessions.setStep({ sessionId: session.id, stepId: step.id, result: 'pass' });
  return session;
}

describe('base changes', () => {
  it("follows the pull request's base, and keeps the one it was tested against", async () => {
    const h = harness();
    const session = await start(h);
    expect(session).toMatchObject({ baseRef: 'main', currentBaseRef: 'main' });
    pull128(h).baseRef = 'release/1.x';
    expect(await h.service.sessions.get(session.id, h.signal)).toMatchObject({
      baseRef: 'main',
      currentBaseRef: 'release/1.x',
    });
    expect(h.store.reviewSessions.get(session.id)?.currentBaseRef).toBe('release/1.x');
  });

  it('blocks Approve after a retarget, warns in the preview, and still offers the other verdicts', async () => {
    const h = harness();
    const session = await passed(h);
    pull128(h).baseRef = 'release/1.x';
    await expect(
      h.service.submit.preview({ sessionId: session.id, verdict: 'approve', summary: '' }, h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'baseChanged' } });
    const preview = await h.service.submit.preview(
      { sessionId: session.id, verdict: 'requestChanges', summary: '' },
      h.signal,
    );
    expect(preview.warnings).toContain('baseChanged');
  });

  it('compares as baseChanged, and Update re-tests every step against the new base', async () => {
    const h = harness();
    const session = await passed(h);
    pull128(h).baseRef = 'release/1.x';
    const comparison = await h.service.sessions.compare(session.id, h.signal);
    expect(comparison).toMatchObject({ status: 'identical', baseChanged: true });
    expect(comparison.retest).toEqual(session.steps.map((s) => s.id));
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    expect(updated).toMatchObject({
      baseRef: 'release/1.x',
      currentBaseRef: 'release/1.x',
      testedSha: sha('a'),
    });
    expect(updated.steps.every((s) => s.retest && s.result === null && s.previous?.result === 'pass')).toBe(
      true,
    );
    // The checklist came from the new base (RV4).
    expect(h.github.calls.filter((c) => c.startsWith('file:')).at(-1)).toMatch(/@release\/1\.x$/);
  });
});

describe('a retarget between preview and post', () => {
  it('refuses to post an Approve previewed before the base changed', async () => {
    const h = harness();
    const session = await passed(h);
    const preview = await h.service.submit.preview(
      { sessionId: session.id, verdict: 'approve', summary: '' },
      h.signal,
    );
    pull128(h).baseRef = 'release/1.x';
    await expect(
      h.service.submit.post({ sessionId: session.id, previewHash: preview.previewHash }, h.signal),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'baseChanged' } });
    expect(h.github.posts).toEqual([]);
  });
});
