/// <reference types="node" />
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

import { BUILTIN_THEMES } from '../src/themes';

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
  // Port 0: the OS picks a free port, so parallel worktrees never collide (spec 04 §2.4).
  server = await createServer({
    configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The gallery dev server did not report a URL.');
  baseUrl = url;
});

test.afterAll(async () => {
  await server.close();
});

// Theming design §7: a screenshot of the gallery in every built-in theme (saved, no pixel baseline).
for (const { id: theme, kind } of Object.values(BUILTIN_THEMES)) {
  test(`the gallery renders every family in the ${theme} theme without console errors`, async ({
    page,
  }, testInfo) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto(`${baseUrl}?theme=${theme}`);
    await expect(page.getByTestId('gallery.ready')).toBeVisible();
    await expect(page.locator('section[data-testid^="gallery."]')).toHaveCount(66);
    expect(await page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(
      kind === 'dark',
    );
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    await page.screenshot({ path: testInfo.outputPath(`gallery-${theme}.png`), fullPage: true });
    expect(errors).toEqual([]);
  });
}
