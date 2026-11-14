import { afterEach, describe, expect, it } from 'vitest';

import { readSuggestions } from '../composables/suggest';
import { useSessionStore } from '../stores/session';
import { byTestId, click, mountReview, startSession, until, waitFor, type TestApp } from './helpers';

// Review Phase 3 plan §3.2.4 (WP 5.16): Suggest steps. The answer is read as untrusted text; on the mock's `review`
// scenario with AI turned on, the dialog shows exactly what would be sent before Send, then the suggestions as text,
// each with Add, which adds it as the tester's own step marked suggested. With AI off, nothing is offered.

describe('reading what the AI answered', () => {
  const answer = (items: unknown): string => `Here you go:\n\n${JSON.stringify(items)}\n\nGood luck.`;

  it('keeps the suggestions the schema reads, in order, without the steps the session has or repeats', () => {
    expect(
      readSuggestions(
        answer([
          { title: 'Refund twice', detail: 'From two tabs.' },
          { title: '  Totals ', detail: null },
          { title: 'refund TWICE' },
          { title: 'Two\nlines' },
          { title: 'x'.repeat(201) },
          { title: 'Refund a partial order' },
          'not an object',
        ]),
        ['Totals'],
      ),
    ).toEqual([
      { title: 'Refund twice', detail: 'From two tabs.' },
      { title: 'Refund a partial order', detail: null },
    ]);
  });

  it('keeps at most 10, and nothing from an answer that holds no JSON array', () => {
    const many = Array.from({ length: 14 }, (_, n) => ({ title: `Step ${n}` }));
    expect(readSuggestions(answer(many), [])).toHaveLength(10);
    for (const text of ['', 'No suggestions.', '[not json', '{"title": "One"}', answer({ title: 'One' })])
      expect(readSuggestions(text, []), text).toEqual([]);
  });
});

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

async function withAi(mounted: TestApp): Promise<void> {
  const core = mounted.shell.core.client;
  await core.ai.setEnabled({ enabled: true });
  const provider = await core.ai.providers.save({
    provider: { kind: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude' },
  });
  await core.ai.providers.setKey({ id: provider.id, key: 'sk-ant-test' });
}

describe('Suggest steps', () => {
  it('is offered only while AI is on', async () => {
    app = await mountReview();
    await startSession(128);
    await waitFor('review.step.add');
    expect(byTestId('review.suggest.open')).toBeNull();
    await withAi(app);
    await waitFor('review.suggest.open');
  });

  it('shows what would be sent first, then the suggestions, and adds one as a suggested step', async () => {
    app = await mountReview();
    await withAi(app);
    await startSession(128);
    await click('review.suggest.open');
    const sent = await waitFor('review.suggest.sent');
    expect(sent.textContent).toContain('Add bulk refunds');
    expect(sent.textContent).toContain('app/Http/Controllers/RefundController.php');
    expect(byTestId('review.suggest.to')?.textContent).toBe('To Anthropic (api.anthropic.com) · claude');
    expect(byTestId('review.suggest.part.files')?.textContent).toContain('4 changed files');
    // Nothing went yet: the list comes only after Send.
    expect(byTestId('review.suggest.list')).toBeNull();

    await click('review.suggest.send');
    const list = await waitFor('review.suggest.list');
    // The mock AI answers four; one repeats a step and one is too long, so two are offered.
    expect(list.querySelectorAll('li')).toHaveLength(2);
    expect(byTestId('review.suggest.item.0')?.textContent).toContain(
      'Refund an order paid in two currencies',
    );

    await click('review.suggest.add.0');
    await waitFor('review.suggest.added.0');
    const sessions = useSessionStore();
    await until(() => sessions.session?.steps.some((step) => step.suggested) ?? false);
    const step = sessions.session!.steps.find((s) => s.suggested)!;
    expect(step).toMatchObject({
      title: 'Refund an order paid in two currencies',
      detail: 'Pay part in EUR and part in USD, refund all of it, and check each total.',
      addedByTester: true,
    });
    await click('review.suggest.close');
    expect((await waitFor(`review.step.${step.id}.added`)).textContent?.trim()).toBe(
      'Added by the tester (suggested)',
    );
  });

  it('says why nothing can go, with the way to Settings, when the provider can’t be used', async () => {
    app = await mountReview();
    const core = app.shell.core.client;
    await core.ai.setEnabled({ enabled: true });
    await core.ai.providers.save({
      provider: {
        kind: 'anthropic',
        name: 'Anthropic',
        baseUrl: 'https://api.anthropic.com',
        model: 'claude',
      },
    });
    await startSession(128);
    await click('review.suggest.open');
    expect((await waitFor('review.suggest.blocked')).textContent).toContain('no key');
    expect(byTestId('review.suggest.send')).toBeNull();
    await click('review.suggest.settings');
    await until(() => byTestId('review.suggest.dialog') === null);
  });
});
