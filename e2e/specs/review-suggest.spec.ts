import { expect } from '../fixtures/app';
import { pagesFor } from '../pages';
import { startProvider, type LocalProvider } from './ai-provider';
import { bodyText, posted, signIn, test } from './review-github';

// Review Phase 3 plan §3.2.4 (WP 5.16): steps suggested by AI, against the real core, the fake GitHub and a local
// OpenAI-compatible provider on loopback, which answers with three suggestions as JSON: one good, one repeating a
// step the Smoke test has, and one too long to keep. Suggest steps… shows only with AI on; it shows exactly what would
// be sent before anything goes, and the provider then receives that and nothing of the session's notes. One suggestion
// is added with Add, marked suggested, and the posted comment names it "(suggested)". Written in the B6 PR; it runs in
// the daily dev run, never in a feature branch.

const SUGGESTIONS = [
  { title: 'Refund an order paid in two currencies', detail: 'Refund all of it, and check each total.' },
  { title: 'Refund two orders at once', detail: null },
  { title: 'x'.repeat(240), detail: null },
];
const ANSWER = `Here are steps to try:\n\n${JSON.stringify(SUGGESTIONS)}`;
const COMMENTS = /^\/repos\/acme\/shop\/issues\/128\/comments$/;

let provider: LocalProvider;
test.beforeEach(async () => {
  provider = await startProvider(ANSWER);
});
test.afterEach(async () => {
  await provider.close();
});

test(
  'suggests steps from #128: what is sent shows first, and an added one is posted as suggested',
  { tag: ['@REVIEW-21'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    // AI off: nothing of it shows.
    await expect(page.getByTestId('review.step.add')).toBeVisible();
    await expect(page.getByTestId('review.suggest.open')).toHaveCount(0);

    await core.ai.setEnabled({ enabled: true });
    await core.ai.providers.save({
      provider: {
        kind: 'openaiCompatible',
        name: 'Local',
        baseUrl: `${provider.origin}/v1`,
        model: 'local-model',
      },
    });
    // A note is the session's own: it never goes.
    const session = (await core.review.sessions.list({})).find((found) => found.number === 128)!;
    await core.review.sessions.setStep({
      sessionId: session.id,
      stepId: 'refunds',
      result: 'fail',
      note: 'SECRET NOTE',
    });
    await page.getByTestId('review.suggest.open').click();
    const sentText = page.getByTestId('review.suggest.sent');
    await expect(sentText).toContainText('Add bulk refunds');
    await expect(sentText).toContainText('Refund two orders at once');
    await expect(sentText).not.toContainText('SECRET NOTE');
    await expect(page.getByTestId('review.suggest.to')).toContainText('Local (127.0.0.1');
    // Nothing went yet.
    expect(provider.sent).toEqual([]);
    const shown = await sentText.innerText();

    await page.getByTestId('review.suggest.send').click();
    await expect(page.getByTestId('review.suggest.list').getByRole('listitem')).toHaveCount(1);
    expect(provider.sent).toHaveLength(1);
    expect(provider.sent[0]?.trim()).toBe(shown.trim());
    await expect(page.getByTestId('review.suggest.item.0')).toContainText(
      'Refund an order paid in two currencies',
    );
    await page.getByTestId('review.suggest.add.0').click();
    await expect(page.getByTestId('review.suggest.added.0')).toBeVisible();
    await page.getByTestId('review.suggest.close').click();
    await expect(
      page.getByTestId('review.step.added-refund-an-order-paid-in-two-currencies.added'),
    ).toHaveText('Added by the tester (suggested)');

    await review.markAll('pass');
    await review.finish();
    await review.postAndWait();
    expect(bodyText(posted(github, 'POST', COMMENTS)[0])).toContain(
      'Refund an order paid in two currencies · *Added by the tester (suggested)*',
    );
    await core.ai.setEnabled({ enabled: false });
  },
);
