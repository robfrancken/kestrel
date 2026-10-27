import { expect } from '../fixtures/app';

import { pagesFor } from '../pages';
import { body, signIn, test, writes } from './review-github';

// Capture and snapshot design §8.3 (WP 14.14b, REVIEW-26) against the real core and the fake GitHub: a finding filed
// from #128's first step, previewed as a comment, and posted on a press: the fake receives exactly one comment, its
// body the preview's, byte for byte, and nothing else (no review, check run or status). Written in the feature branch
// and run by the daily dev run.

test(
  'a finding posts one comment, exactly as previewed, on a press',
  { tag: ['@REVIEW-26'] },
  async ({ page, core, github }) => {
    const review = pagesFor(page).review;
    await signIn(core);
    await review.show();
    await review.chooseRepository('acme/shop');
    await review.open(128);
    await review.start();
    const row = page.locator('li[data-testid^="review.step."][data-result]').first();
    const stepId = ((await row.getAttribute('data-testid')) ?? '').slice('review.step.'.length);
    await row.hover();
    await page.getByTestId(`review.step.${stepId}.finding`).click();
    await page.getByTestId('review.finding.file.titleInput').fill('Refunding two orders fails');
    await page.getByTestId('review.finding.file.submit').click();
    await expect(page.getByTestId('review.finding.view.title')).toHaveText('Refunding two orders fails');

    const before = writes(github).length;
    await page.getByTestId('review.finding.preview.comment').click();
    const preview = (await page.getByTestId('review.finding.preview.body').textContent()) ?? '';
    expect(preview).toContain('Refunding two orders fails');
    expect(writes(github).slice(before)).toEqual([]);

    await page.getByTestId('review.finding.postConfirm').click();
    await expect(page.getByTestId('review.finding.posted')).toBeVisible();
    const made = writes(github).slice(before);
    expect(made).toHaveLength(1);
    expect(made[0]?.method).toBe('POST');
    expect(made[0]?.path).toMatch(/^\/repos\/acme\/shop\/issues\/128\/comments$/);
    expect(body(made[0])['body']).toBe(preview);
  },
);
