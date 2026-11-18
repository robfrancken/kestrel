import type { OriginPort } from '@suite/rpc';
import { describe, expect, it } from 'vitest';

import { harness, sha, shop, type Harness } from './fakes';

// Review Phase 3 plan §3.2.4 (WP 5.16, 2.71.0): steps suggested by AI. The review service hands the AI layer's
// suggester the pull request's title, its body (8 KiB), its changed file names (300) and the step titles, and nothing
// else: no note, evidence, capture or code, and none of review's services, so nothing it answers can submit, withdraw,
// post or set a result. An added suggestion keeps its detail and mark through update and Update, and posts
// "(suggested)".

const origin = { id: 'o1', windowId: 'w1' } as OriginPort;
const start = (h: Harness) =>
  h.service.sessions.start({ repository: shop, number: 128, checklist: { kind: 'builtIn' } }, h.signal);
const pull128 = (h: Harness) => h.github.pullRequests.find((p) => p.number === 128)!;

/** main is at `base`, and the host compares it with the tested commit as `files`. */
function changed(h: Harness, files: string[], base = sha('m')) {
  h.github.branches.set('main', { name: 'main', sha: base } as never);
  h.github.comparisons.set(`${base}...${sha('a')}`, { status: 'ahead', aheadBy: 3, files, truncated: false });
}

describe('what review hands the suggester', () => {
  it('is the title, the body, the changed files and the step titles, and nothing else', async () => {
    const h = harness();
    changed(h, ['app/Refund.php', 'tests/RefundTest.php']);
    const session = await start(h);
    h.service.sessions.setStep({
      sessionId: session.id,
      stepId: session.steps[0]!.id,
      result: 'fail',
      note: 'SECRET NOTE',
    });
    const preview = await h.service.steps.suggest(session.id, origin, h.signal);

    expect(preview).toMatchObject({ needsReview: true, blocked: null });
    expect(h.suggested).toHaveLength(1);
    const [{ input, origin: asked }] = h.suggested as [{ input: Record<string, unknown>; origin: unknown }];
    expect(Object.keys(input).sort()).toEqual(['body', 'files', 'steps', 'title']);
    expect(input).toEqual({
      title: pull128(h).title,
      body: pull128(h).body,
      files: ['app/Refund.php', 'tests/RefundTest.php'],
      steps: session.steps.map((step) => step.title),
    });
    expect(JSON.stringify(input)).not.toContain('SECRET NOTE');
    // The window that asked, so ai.complete takes the context there only.
    expect(asked).toBe(origin);
  });

  it('cuts the body at 8 KiB and the files at 300, and sends no files when the host can’t compare', async () => {
    const h = harness();
    pull128(h).body = 'é'.repeat(5_000);
    changed(
      h,
      Array.from({ length: 320 }, (_, n) => `f${n}.php`),
    );
    const session = await start(h);
    await h.service.steps.suggest(session.id, origin, h.signal);
    const input = h.suggested[0]!.input as { body: string; files: string[] };
    expect(Buffer.byteLength(input.body)).toBe(8 * 1024);
    expect(input.files).toHaveLength(300);

    h.github.branches.clear();
    await h.service.steps.suggest(session.id, origin, h.signal);
    expect((h.suggested[1]!.input as { files: string[] }).files).toEqual([]);
  });

  it('asks nothing for a session that isn’t there', async () => {
    const h = harness();
    await expect(h.service.steps.suggest('nope', origin, h.signal)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(h.suggested).toEqual([]);
  });
});

describe('a suggestion the tester added', () => {
  it('keeps its detail and mark beside a typed step, and through Update', async () => {
    const h = harness();
    const session = await start(h);
    const added = h.service.sessions.update(session.id, {
      extraSteps: ['Check the PDF', { title: 'Refund twice', detail: 'From two tabs.', suggested: true }],
    });
    expect(added.steps.slice(-2)).toEqual([
      expect.objectContaining({ id: 'added-check-the-pdf', detail: null, addedByTester: true }),
      expect.objectContaining({
        id: 'added-refund-twice',
        detail: 'From two tabs.',
        addedByTester: true,
        suggested: true,
      }),
    ]);
    expect(added.steps.at(-2)).not.toHaveProperty('suggested');

    pull128(h).headSha = sha('b');
    h.github.comparisons.set(`${sha('a')}...${sha('b')}`, {
      status: 'ahead',
      aheadBy: 1,
      files: ['README.md'],
      truncated: false,
    });
    const updated = await h.service.sessions.updateHead(session.id, h.signal);
    expect(updated.steps.find((step) => step.id === 'added-refund-twice')).toMatchObject({
      detail: 'From two tabs.',
      suggested: true,
    });
  });
});
