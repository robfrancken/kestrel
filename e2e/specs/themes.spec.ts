import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Page } from '@playwright/test';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { stubFileDialogs } from './helpers';

// Theming design §7 e2e (APP-3): the light and dark picks follow the OS in system mode; a VS Code theme is imported,
// saved and picked; editing its file on disk restyles the window; removing it falls back with a toast.

/** A VS Code theme from microsoft/vscode (MIT), kept with the core's importer tests. */
const VS_CODE_THEME = path.resolve(__dirname, '../../packages/core/test/themes/fixtures/vscode/dark_vs.json');

const theme = (page: Page) => page.locator('html');
const token = (page: Page, name: string) =>
  page.evaluate((property) => document.documentElement.style.getPropertyValue(property), name);

test(
  'system mode follows the OS between the light and the dark pick',
  { tag: ['@APP-3'] },
  async ({ page, core }) => {
    await core.settings.set({ key: 'appearance.lightTheme', value: 'solarized-light' });
    await core.settings.set({ key: 'appearance.darkTheme', value: 'nord' });
    await core.settings.set({ key: 'appearance.theme', value: 'system' });
    for (const [scheme, id] of [
      ['light', 'solarized-light'],
      ['dark', 'nord'],
      ['light', 'solarized-light'],
    ] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await expect(theme(page)).toHaveAttribute('data-theme', id);
    }
  },
);

test(
  'a VS Code theme is imported and picked, follows its file live, and falls back when removed',
  { tag: ['@APP-3'] },
  async ({ page, app, core, dataDir }) => {
    // Not <tmp>/suite-*: the core refuses those as an earlier core's temp folder, even for a file the user chose.
    const folder = mkdtempSync(path.join(tmpdir(), 'e2e-theme-'));
    try {
      const source = path.join(folder, 'dark_vs.json');
      copyFileSync(VS_CODE_THEME, source);
      await core.settings.set({ key: 'appearance.theme', value: 'dark' });
      await stubFileDialogs(app, { open: [source] });

      const { settings } = pagesFor(page);
      await settings.open();
      await settings.importTheme();
      await expect(theme(page)).toHaveAttribute('data-theme', 'custom:dark-visual-studio');
      await expect.poll(() => token(page, '--background')).toBe('#1e1e1e');
      await expect(settings.themeCard('custom:dark-visual-studio')).toHaveAttribute('aria-checked', 'true');

      // Edited outside the app: the window restyles without a reload.
      const file = path.join(dataDir, 'themes', 'dark-visual-studio.json');
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { tokens: Record<string, string> };
      writeFileSync(file, JSON.stringify({ ...saved, tokens: { ...saved.tokens, background: '#10243a' } }));
      await expect.poll(() => token(page, '--background')).toBe('#10243a');

      // Removed outside the app: the dark default (Graphite) applies, with a toast saying so.
      rmSync(file);
      await expect(theme(page)).toHaveAttribute('data-theme', 'graphite');
      await expect(page.getByText(/custom:dark-visual-studio.*isn't available/)).toBeVisible();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  },
);
