import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';

// Review Phase 2 plan §3.4, "UI" (WP 14.10, REVIEW-11, REVIEW-12) on the mock's `review` scenario: screenshots added
// to #128's steps by picking, pasting on the focused row and dropping; an SVG named .png refused; thumbnails and the
// viewer from blob URLs of the mock's bytes; the viewer with the keyboard; Copy image (the fake clipboard gets a PNG,
// from a JPEG too); Delete after its confirmation; Export evidence… into a typed folder (the mock counts every
// absolute path as chosen); axe; and screenshots in Graphite and Graphite Light. The images are drawn by Chromium's
// canvas, so they are real PNG and JPEG files.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';
const REFUNDS = 'refunds';
const SIGN_IN = 'sign-in-as-the-seeded-admin';

async function openSession(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await openApp(page, app, { scenario: 'review', settings });
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${SHOP}`).click();
  await page.getByTestId('shell.switcher.review').click();
  await page.getByTestId('review.pulls.item.128').click();
  await page.getByTestId('review.session.start').click();
  await expect(page.getByTestId('review.checklist')).toBeVisible();
}

/** A picture drawn on a canvas in the page, encoded as `type`. */
async function drawn(
  page: Page,
  type: 'image/png' | 'image/jpeg',
  width = 640,
  height = 400,
): Promise<Buffer> {
  const base64 = await page.evaluate(
    ({ type, width, height }) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d')!;
      const gradient = context.createLinearGradient(0, 0, width, height);
      gradient.addColorStop(0, '#2f6fed');
      gradient.addColorStop(1, '#f2a33a');
      context.fillStyle = gradient;
      context.fillRect(0, 0, width, height);
      context.fillStyle = '#ffffff';
      context.fillRect(width / 8, height / 4, width / 2, height / 6);
      const url = canvas.toDataURL(type);
      return url.slice(url.indexOf(',') + 1);
    },
    { type, width, height },
  );
  return Buffer.from(base64, 'base64');
}

const thumbs = (page: Page, stepId: string): Locator =>
  page.locator(
    `[data-testid^="review.step.${stepId}.evidence."]:not([data-testid$=".add"]):not([data-testid$=".file"])`,
  );

async function pick(page: Page, stepId: string, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId(`review.step.${stepId}.evidence.add`).click();
  await (await chooser).setFiles(files);
}

/** Sends `event` (paste or drop) carrying a PNG at the element that has the focus, or at `testId`'s element. */
async function sendImage(page: Page, event: 'paste' | 'drop', testId?: string): Promise<void> {
  await page.evaluate(
    async ({ event, testId }) => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 200;
      canvas.getContext('2d')!.fillRect(0, 0, 160, 100);
      const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), 'image/png'));
      const transfer = new DataTransfer();
      transfer.items.add(new File([blob], 'pasted.png', { type: 'image/png' }));
      const target = testId ? document.querySelector(`[data-testid="${testId}"]`)! : document.activeElement!;
      if (event === 'paste')
        target.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
        );
      else
        for (const type of ['dragenter', 'dragover', 'drop'])
          target.dispatchEvent(
            new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }),
          );
    },
    { event, testId },
  );
}

test('adds screenshots by picking, pasting on the focused row and dropping, and refuses an SVG', async ({
  page,
}) => {
  await openSession(page);
  await pick(page, REFUNDS, [
    { name: 'refund.png', mimeType: 'image/png', buffer: await drawn(page, 'image/png') },
  ]);
  await expect(thumbs(page, REFUNDS)).toHaveCount(1);
  await expect(thumbs(page, REFUNDS).locator('img')).toHaveAttribute('src', /^blob:/);

  await page.getByTestId(`review.step.${REFUNDS}.pass`).focus();
  await sendImage(page, 'paste');
  await expect(thumbs(page, REFUNDS)).toHaveCount(2);

  // A paste in the note is the note's.
  await page.getByTestId(`review.step.${REFUNDS}.addNote`).click();
  await page.getByTestId(`review.step.${REFUNDS}.note`).focus();
  await sendImage(page, 'paste');
  await sendImage(page, 'drop', `review.step.${SIGN_IN}`);
  await expect(thumbs(page, SIGN_IN)).toHaveCount(1);
  await expect(thumbs(page, REFUNDS)).toHaveCount(2);

  await pick(page, REFUNDS, [
    {
      name: 'drawing.png',
      mimeType: 'image/png',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    },
  ]);
  await expect(page.getByText('Only PNG, JPEG and WebP screenshots can be kept')).toBeVisible();
  await expect(thumbs(page, REFUNDS)).toHaveCount(2);
});

test('views with the keyboard, copies a JPEG as a PNG, and deletes after asking', async ({ page }) => {
  await openSession(page);
  await pick(page, REFUNDS, [
    { name: 'before.jpg', mimeType: 'image/jpeg', buffer: await drawn(page, 'image/jpeg', 1440, 900) },
    { name: 'after.png', mimeType: 'image/png', buffer: await drawn(page, 'image/png') },
  ]);
  await expect(thumbs(page, REFUNDS)).toHaveCount(2);

  await thumbs(page, REFUNDS).first().focus();
  await page.keyboard.press('Enter');
  const viewer = page.getByTestId('review.evidence.viewer');
  await expect(viewer).toBeVisible();
  const caption = page.getByTestId('review.evidence.caption');
  await expect(caption).toContainText('1 of 2 · Refund two orders at once · 1440 × 900');
  await expect(page.getByTestId('review.evidence.image')).toHaveAttribute('src', /^blob:/);
  await page.keyboard.press('ArrowRight');
  await expect(caption).toContainText('2 of 2 · Refund two orders at once · 640 × 400');
  await page.keyboard.press('ArrowLeft');
  await expect(caption).toContainText('1 of 2');

  // The fake clipboard records what Copy image writes.
  await page.evaluate(() => {
    const copied: string[][] = [];
    Object.assign(window, { copied });
    navigator.clipboard.write = async (items) => {
      for (const item of items) {
        const blob = await item.getType('image/png');
        const head = [...new Uint8Array(await blob.slice(0, 4).arrayBuffer())];
        copied.push([...item.types, head.map((byte) => byte.toString(16)).join(' ')]);
      }
    };
  });
  await page.getByTestId('review.evidence.copy').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { copied: string[][] }).copied))
    .toEqual([['image/png', '89 50 4e 47']]);

  await page.getByTestId('review.evidence.remove').click();
  await page.getByTestId('shell.dialog.cancel').click();
  await expect(thumbs(page, REFUNDS)).toHaveCount(2);
  await page.getByTestId('review.evidence.remove').click();
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(thumbs(page, REFUNDS)).toHaveCount(1);
  await expect(caption).toContainText('1 of 1 · Refund two orders at once · 640 × 400');

  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
});

test('exports the evidence into the folder typed in a browser, and names it in a toast', async ({ page }) => {
  await openSession(page);
  await pick(page, REFUNDS, [
    { name: 'refund.png', mimeType: 'image/png', buffer: await drawn(page, 'image/png') },
  ]);
  await expect(thumbs(page, REFUNDS)).toHaveCount(1);
  await page.getByTestId('review.session.header.more').click();
  await page.getByTestId('review.evidence.export').click();
  await page.getByTestId('shell.dialog.input').fill('/Users/ana/Desktop');
  await page.getByTestId('shell.dialog.confirm').click();
  await expect(
    page.getByText(/Exported the evidence to \/Users\/ana\/Desktop\/acme-shop-128-[0-9a-f]{7}/),
  ).toBeVisible();
});

test('has no serious axe violations with screenshots and the viewer open', async ({ page }) => {
  await openSession(page);
  await pick(page, REFUNDS, [
    { name: 'refund.png', mimeType: 'image/png', buffer: await drawn(page, 'image/png') },
  ]);
  await expect(thumbs(page, REFUNDS)).toHaveCount(1);
  const serious = async (include: string): Promise<string[]> =>
    (await new AxeBuilder({ page }).include(include).analyze()).violations
      .filter((v) => v.impact === 'serious' || v.impact === 'critical')
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(await serious('[data-testid="review.checklist"]')).toEqual([]);
  await thumbs(page, REFUNDS).first().click();
  await expect(page.getByTestId('review.evidence.viewer')).toBeVisible();
  expect(await serious('[data-testid="review.evidence.viewer"]')).toEqual([]);
});

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  test(`screenshots (${theme})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
    const pickTheme = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
    await openSession(page, { 'appearance.theme': kind, [pickTheme]: theme });
    await pick(page, REFUNDS, [
      { name: 'before.jpg', mimeType: 'image/jpeg', buffer: await drawn(page, 'image/jpeg', 1440, 900) },
      { name: 'after.png', mimeType: 'image/png', buffer: await drawn(page, 'image/png') },
    ]);
    await pick(page, SIGN_IN, [
      { name: 'signed-in.png', mimeType: 'image/png', buffer: await drawn(page, 'image/png') },
    ]);
    await expect(thumbs(page, REFUNDS)).toHaveCount(2);
    await expect(thumbs(page, SIGN_IN)).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath(`review-evidence-${theme}.png`) });
    await thumbs(page, REFUNDS).first().click();
    await expect(page.getByTestId('review.evidence.image')).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`review-evidence-viewer-${theme}.png`) });
  });
}
