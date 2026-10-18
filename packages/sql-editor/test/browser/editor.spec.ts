/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

import { SAMPLE } from '../../dev/fixture';

// The demo harness in Chromium (WP 1.10 acceptance criteria 1, 2, 4, 5 and 6; WP 10.3, SQL-16: Vim mode).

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

for (const vim of [false, true]) {
  const name = vim
    ? 'typing in Vim insert mode in a 5 MB script stays under 16 ms (WP 10.3)'
    : 'a 5 MB script opens in under a second and typing stays under 16 ms (acceptance criterion 4)';
  test(name, async ({ page }, testInfo) => {
    await benchmark(page, testInfo, vim);
  });
}

async function benchmark(page: Page, testInfo: TestInfo, vim: boolean): Promise<void> {
  await open(page, vim ? '?vim=1' : '');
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
  if (vim) {
    await expect(vimStatus(page)).toContainText('NORMAL');
    // Append at the end of the line: Vim's insert mode.
    await page.keyboard.press('Shift+A');
    await expect(vimStatus(page)).toContainText('INSERT');
    await page.getByTestId('demo.resetTyping').click();
    await page.locator('.cm-content').focus();
  } else {
    await page.keyboard.press('End');
  }
  await page.keyboard.type(' -- typing benchmark in a 5 MB document', { delay: 30 });
  await expect(page.getByTestId('demo.typing')).not.toHaveText('');
  const typing = JSON.parse((await page.getByTestId('demo.typing').textContent()) ?? '{}') as {
    samples: number;
    median: number;
    p95: number;
    max: number;
  };

  const report = { vim, loadMs, typing };
  await testInfo.attach('benchmarks.json', {
    body: JSON.stringify(report, null, 2),
    contentType: 'application/json',
  });
  console.log(`sql-editor benchmarks: ${JSON.stringify(report)}`);
  expect(loadMs).toBeLessThan(1000);
  expect(typing.samples).toBeGreaterThan(20);
  expect(typing.p95).toBeLessThan(16);
}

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

// WP 10.3 (SQL-16): Vim mode, with ?vim=1.

const vimStatus = (page: Page) => page.getByTestId('sql-editor.vimStatus');

const editorText = (page: Page): Promise<string> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll('.cm-content .cm-line'), (line) => line.textContent ?? '').join(
      '\n',
    ),
  );

/** Opens the demo in Vim mode with `text`, the cursor at its start, in normal mode. */
async function openVim(page: Page, text: string, query = ''): Promise<string[]> {
  const errors = await open(page, `?vim=1${query ? `&${query}` : ''}`);
  await expect(vimStatus(page)).toContainText('NORMAL');
  await page.locator('.cm-content').click();
  // Default-mode keys would type here, so the text goes in through insert mode.
  await page.keyboard.press('Escape');
  await page.keyboard.type('ggdG');
  await page.keyboard.press('i');
  await page.keyboard.insertText(text);
  await page.keyboard.press('Escape');
  await page.keyboard.type('gg0');
  await expect(vimStatus(page)).toContainText('NORMAL');
  return errors;
}

test('Vim mode: motions, dd, u, Ctrl+R, visual yank and put, / search', async ({ page }) => {
  const errors = await openVim(page, 'SELECT 1;\nSELECT 2;\nSELECT 3;');
  await page.keyboard.type('jdd');
  expect(await editorText(page)).toBe('SELECT 1;\nSELECT 3;');
  await page.keyboard.type('u');
  expect(await editorText(page)).toBe('SELECT 1;\nSELECT 2;\nSELECT 3;');
  await page.keyboard.press('Control+r');
  expect(await editorText(page)).toBe('SELECT 1;\nSELECT 3;');
  await page.keyboard.type('u');
  // hjkl: down twice, up once, right to the "2", left to the space before it.
  await page.keyboard.type('gg0jjklllllllh');
  await page.keyboard.type('x');
  expect(await editorText(page)).toBe('SELECT 1;\nSELECT2;\nSELECT 3;');
  await page.keyboard.type('u');
  // Visual yank of "SELECT" on the first line, put after the last line's end.
  await page.keyboard.type('gg0vey');
  await page.keyboard.type('G$p');
  expect(await editorText(page)).toBe('SELECT 1;\nSELECT 2;\nSELECT 3;SELECT');
  // / search: to the "2", then delete it.
  await page.keyboard.type('gg0/2');
  await page.keyboard.press('Enter');
  await page.keyboard.type('x');
  expect(await editorText(page)).toBe('SELECT 1;\nSELECT ;\nSELECT 3;SELECT');
  expect(errors).toEqual([]);
});

test('Vim mode: Mod+Enter runs in normal mode, :w reaches the host, a reserved chord passes through', async ({
  page,
}) => {
  await openVim(page, 'SELECT 1;');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => lastRun(page)).toEqual({ mode: 'statement', sql: 'SELECT 1', sqlOffset: 0 });
  await page.keyboard.type(':w');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('demo.exCommand')).toHaveText('write');
  // Ctrl+B is reserved in the demo: Vim's Ctrl+B (page up) doesn't run, and the page sees the key unprevented.
  await page.evaluate(() => {
    document.addEventListener(
      'keydown',
      (event) => document.body.setAttribute('data-last-prevented', String(event.defaultPrevented)),
      { once: true },
    );
  });
  await page.keyboard.press('Control+b');
  await expect(page.locator('body')).toHaveAttribute('data-last-prevented', 'false');
  expect(await editorText(page)).toBe('SELECT 1;');
});

for (const theme of ['light', 'dark'] as const) {
  test(`Vim mode: the status line in the ${theme} theme, with no serious axe violations`, async ({
    page,
  }, testInfo) => {
    const errors = await openVim(page, 'SELECT 1;\nSELECT 2;', `theme=${theme}`);
    const status = vimStatus(page);
    await expect(status).toHaveAttribute('role', 'status');
    await expect(status).toHaveAttribute('aria-live', 'polite');
    await page.keyboard.type('i');
    await expect(status).toContainText('INSERT');
    await page.keyboard.press('Escape');
    // Pending keys: a count and an operator waiting for a motion.
    await page.keyboard.type('2d');
    await expect(status).toContainText('2d');
    await page.keyboard.press('Escape');
    await page.keyboard.type('V');
    await expect(status).toContainText('VISUAL LINE');

    const colors = await page.evaluate(() => {
      const probe = document.createElement('span');
      document.body.append(probe);
      const token = (name: string): string => {
        probe.style.color = `var(--${name})`;
        return getComputedStyle(probe).color;
      };
      const tokens = { background: token('background'), foreground: token('foreground') };
      probe.remove();
      const bar = document.querySelector('[data-testid="sql-editor.vimStatus"]');
      const style = bar ? getComputedStyle(bar) : null;
      return { ...tokens, barBackground: style?.backgroundColor, barColor: style?.color };
    });
    expect(colors.barBackground).toBe(colors.background);
    expect(colors.barColor).toBe(colors.foreground);

    // An unknown ex command's message is in the editor's error colour, not the extension's inline red.
    await page.keyboard.press('Escape');
    await page.keyboard.type(':nonsense');
    await page.keyboard.press('Enter');
    const message = page.locator('.cm-vim-message');
    await expect(message).toContainText('Not an editor command');
    const errorColor = await page.evaluate(() => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--editor-error)';
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      return color;
    });
    await expect(message).toHaveCSS('color', errorColor);

    const results = await new AxeBuilder({ page }).include('[data-testid="sql-editor"]').analyze();
    const serious = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    await page.screenshot({ path: testInfo.outputPath(`sql-editor-vim-${theme}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}
