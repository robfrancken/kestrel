/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

import { SAMPLE } from '../../dev/fixture';

// The demo harness in Chromium (WP 1.10 acceptance criteria 1, 2, 4, 5 and 6).

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
  // Port 0: the OS picks a free port, so parallel worktrees never collide (spec 04 §2.4).
  server = await createServer({
    configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The demo dev server did not report a URL.');
  baseUrl = url;
});

test.afterAll(async () => {
  await server.close();
});

async function open(page: Page, query = ''): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${baseUrl}${query}`);
  await expect(page.locator('.cm-content')).toBeVisible();
  return errors;
}

/** Replaces the editor's text by typing, then puts the cursor at `cursor` (an offset into `text`). */
async function setText(page: Page, text: string, cursor = text.length): Promise<void> {
  await page.locator('.cm-content').click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.insertText(text);
  await page.keyboard.press('ControlOrMeta+Home');
  // ArrowRight moves by character, and an emoji is two UTF-16 units: count code points.
  for (let i = 0; i < Array.from(text.slice(0, cursor)).length; i++) await page.keyboard.press('ArrowRight');
}

const lastRun = async (page: Page): Promise<unknown> =>
  JSON.parse((await page.getByTestId('demo.lastRun').textContent()) || 'null');

test('run events: statement at the cursor, selection and all (acceptance criterion 1)', async ({ page }) => {
  const errors = await open(page);
  const text = "SELECT '🎉';\n\nSELECT 2\n  FROM t;";
  await setText(page, text, text.indexOf('FROM'));
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect
    .poll(() => lastRun(page))
    .toEqual({
      mode: 'statement',
      sql: 'SELECT 2\n  FROM t',
      sqlOffset: text.indexOf('SELECT 2'),
    });

  await page.keyboard.press('Shift+End');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect
    .poll(() => lastRun(page))
    .toEqual({ mode: 'selection', sql: 'FROM t;', sqlOffset: text.indexOf('FROM') });

  await page.keyboard.press('ControlOrMeta+Shift+Enter');
  await expect.poll(() => lastRun(page)).toEqual({ mode: 'all', sql: text, sqlOffset: 0 });

  await setText(page, text, text.indexOf('\n\n') + 1);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.locator('.cm-run-hint')).toBeVisible();
  expect(errors).toEqual([]);
});

test('alias-aware completion pops up for "o." (acceptance criterion 2)', async ({ page }) => {
  await open(page);
  const text = 'SELECT  FROM orders o JOIN customers c ON c.id = o.customer_id';
  await setText(page, text, 'SELECT '.length);
  await page.keyboard.type('o.');
  const popup = page.locator('.cm-tooltip-autocomplete');
  await expect(popup).toBeVisible();
  await expect(popup.getByText('customer_id', { exact: true })).toBeVisible();
  await expect(popup.getByText('email', { exact: true })).toHaveCount(0);
  await page.keyboard.type('pla');
  await expect(popup.locator('li[aria-selected]')).toContainText('placedAt');
  await page.keyboard.press('Enter');
  await expect(page.locator('.cm-content')).toContainText('SELECT o."placedAt" FROM');
});

test('error markers render with a hover message and revealRange selects (acceptance criterion 5)', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('demo.errorMarker').click();
  const underline = page.locator('.cm-lintRange-error').first();
  await expect(underline).toHaveText('JOIN');
  await expect(page.locator('.cm-gutter-lint .cm-lint-marker-error')).toHaveCount(1);
  await underline.hover();
  await expect(page.locator('.cm-tooltip-lint')).toContainText('syntax error at or near "JOIN"');

  await page.getByTestId('demo.reveal').click();
  const cursor = JSON.parse((await page.getByTestId('demo.cursor').textContent()) || 'null') as unknown;
  const from = SAMPLE.lastIndexOf('UPDATE');
  expect(cursor).toEqual({ offset: from + 'UPDATE'.length, selection: { from, to: from + 'UPDATE'.length } });
});

test('a 5 MB script opens in under a second and typing stays under 16 ms (acceptance criterion 4)', async ({
  page,
}, testInfo) => {
  await open(page);
  // Warm-up: the first large open also allocates the script string.
  await page.getByTestId('demo.large').click();
  await expect(page.getByTestId('demo.loadMs')).not.toHaveText('');
  await page.getByTestId('demo.large').click();
  await expect(page.getByTestId('demo.loadMs')).not.toHaveText('');
  const loadMs = Number(await page.getByTestId('demo.loadMs').textContent());

  // Let the stepped statement index finish, then type in the middle of the document.
  await page.waitForTimeout(2000);
  await page.locator('.cm-content').click();
  for (let i = 0; i < 40; i++) await page.keyboard.press('PageDown');
  await page.keyboard.press('End');
  await page.getByTestId('demo.resetTyping').click();
  await page.locator('.cm-activeLine').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' -- typing benchmark in a 5 MB document', { delay: 30 });
  await expect(page.getByTestId('demo.typing')).not.toHaveText('');
  const typing = JSON.parse((await page.getByTestId('demo.typing').textContent()) ?? '{}') as {
    samples: number;
    median: number;
    p95: number;
    max: number;
  };

  const report = { loadMs, typing };
  await testInfo.attach('benchmarks.json', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });
  console.log(`sql-editor benchmarks: ${JSON.stringify(report)}`);
  expect(loadMs).toBeLessThan(1000);
  expect(typing.samples).toBeGreaterThan(20);
  expect(typing.p95).toBeLessThan(16);
});

for (const theme of ['light', 'dark'] as const) {
  test(`the ${theme} theme follows the tokens (acceptance criterion 6)`, async ({ page }, testInfo) => {
    const errors = await open(page, `?theme=${theme}`);
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
      theme === 'dark',
    );
    const colors = await page.evaluate(() => {
      const css = (el: Element | null, prop: string): string =>
        el ? getComputedStyle(el).getPropertyValue(prop) : '';
      const probe = document.createElement('span');
      probe.style.color = 'var(--background)';
      document.body.append(probe);
      const background = getComputedStyle(probe).color;
      probe.remove();
      return { editor: css(document.querySelector('.cm-editor'), 'background-color'), background };
    });
    expect(colors.editor).toBe(colors.background);
    await page.locator('.cm-content').click();
    await page.getByTestId('demo.errorMarker').click();
    await page.screenshot({ path: testInfo.outputPath(`sql-editor-${theme}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}
