import type { CoreClient } from '@suite/rpc';
import { StepSuggestionSchema } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { reviewScenario, shop } from './helpers';

// Review Phase 3 plan §3.2.4 (2.71.0) in the mock: review.steps.suggest answers what would go to the AI, as an
// ai.context preview always shown first; ai.complete streams the mock AI's canned suggestions; one added through
// review.sessions.update is the tester's step with its detail, marked suggested.

let close: (() => void) | null = null;
afterEach(() => close?.());

const started = (core: CoreClient) =>
  core.review.sessions.start({ repository: shop, number: 128, checklist: { kind: 'builtIn' } });

async function withAi(core: CoreClient): Promise<void> {
  await core.ai.setEnabled({ enabled: true });
  const provider = await core.ai.providers.save({
    provider: { kind: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude' },
  });
  await core.ai.providers.setKey({ id: provider.id, key: 'sk-ant-test' });
}

describe('steps suggested by AI in the mock', () => {
  it('says why nothing can go while AI is off', async () => {
    const ctx = reviewScenario();
    close = ctx.close;
    const session = await started(ctx.core);
    const preview = await ctx.core.review.steps.suggest({ sessionId: session.id });
    expect(preview).toMatchObject({ blocked: 'aiDisabled', user: '', parts: [] });
  });

  it('shows the pull request, its files and the step titles first, and nothing else of the session', async () => {
    const ctx = reviewScenario();
    close = ctx.close;
    const { core } = ctx;
    await withAi(core);
    const session = await started(core);
    await core.review.sessions.setStep({
      sessionId: session.id,
      stepId: session.steps[0]!.id,
      result: 'fail',
      note: 'secret note',
    });
    const preview = await core.review.steps.suggest({ sessionId: session.id });
    expect(preview).toMatchObject({ blocked: null, needsReview: true, model: 'claude' });
    expect(preview.parts.map((part) => part.kind)).toEqual(['instructions', 'pullRequest', 'files', 'steps']);
    expect(preview.parts.find((part) => part.kind === 'files')?.count).toBe(4);
    expect(preview.user).toContain('Add bulk refunds');
    expect(preview.user).toContain('app/Http/Controllers/RefundController.php');
    expect(preview.user).toContain(session.steps[0]!.title);
    expect(preview.user).not.toContain('secret note');
  });

  it('streams suggestions that read as text, and adds one as a suggested step with its detail', async () => {
    const ctx = reviewScenario();
    close = ctx.close;
    const { core } = ctx;
    await withAi(core);
    const session = await started(core);
    const preview = await core.review.steps.suggest({ sessionId: session.id });
    let text = '';
    const done = new Promise<void>((resolve) => {
      core.on('ai.delta', (delta) => (text += delta.text));
      core.on('ai.finished', () => resolve());
    });
    await core.ai.complete({ contextHash: preview.hash });
    await done;
    const listed = JSON.parse(text.slice(text.indexOf('['))) as unknown[];
    const read = listed.flatMap((one) => StepSuggestionSchema.safeParse(one).data ?? []);
    expect(read.map((one) => one.title)).toContain('Refund an order paid in two currencies');
    expect(read.length).toBeLessThan(listed.length);

    const updated = await core.review.sessions.update({
      sessionId: session.id,
      patch: { extraSteps: ['Typed by me', { ...read[0]!, suggested: true }] },
    });
    expect(updated.steps.slice(-2)).toMatchObject([
      { title: 'Typed by me', detail: null, addedByTester: true },
      { title: read[0]!.title, detail: read[0]!.detail, addedByTester: true, suggested: true },
    ]);
    expect(updated.steps.at(-2)).not.toHaveProperty('suggested');
  });
});
