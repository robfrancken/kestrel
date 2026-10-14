/// <reference types="node" />
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { BUILTIN_THEMES, READY_THEME_IDS } from '@suite/ui-kit/themes';

import { openApp, startMockApp, type MockApp } from '../_harness';
import { SCREENS } from './screens';

// WP 3.6 Task 1 (acceptance criterion 1): axe-core over every main screen in mock mode, reached with data and with
// its menus and dialogs open. Serious and critical violations fail; every violation is listed in the test's
// annotations and recorded in docs/audits/1.0.md. Theming design §7: in every built-in theme, picked for its mode
// through the settings, except the five whose palettes arrive with design-language D5 (until then copies of a
// Graphite twin).

test.describe.configure({ timeout: 120_000 });

const OUT = fileURLToPath(new URL('../../../../../test-results/a11y/axe', import.meta.url));

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

for (const { id: theme, kind } of READY_THEME_IDS.map((id) => BUILTIN_THEMES[id])) {
  for (const screen of SCREENS) {
    test(`axe: ${screen.name} (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
      const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
      await openApp(page, app, { settings: { 'appearance.theme': kind, [pick]: theme } });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('html')).toHaveClass(kind === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      await screen.open(page);
      const results = await new AxeBuilder({ page }).analyze();
      // Every violation, whatever its impact, for the audit (docs/audits/1.0.md).
      const file = `${screen.name.replace(/[^a-z0-9]+/gi, '-')}-${theme}.json`;
      await mkdir(OUT, { recursive: true });
      await writeFile(
        path.join(OUT, file),
        JSON.stringify(
          results.violations.map((v) => ({
            id: v.id,
            impact: v.impact,
            help: v.help,
            nodes: v.nodes.map((n) => ({
              target: n.target.join(' '),
              html: n.html.slice(0, 300),
              why: n.failureSummary,
            })),
          })),
          null,
          2,
        ),
      );
      const summary = results.violations.map((v) => `${v.impact} ${v.id} (${v.nodes.length})`);
      test.info().annotations.push({ type: 'axe', description: summary.join(', ') || 'no violations' });
      const serious = results.violations
        .filter((v) => v.impact === 'serious' || v.impact === 'critical')
        .map(
          (v) =>
            `${v.impact} ${v.id}: ${v.help} [${v.nodes.length}]\n${v.nodes
              .slice(0, 4)
              .map(
                (n) => `  ${n.target.join(' ')}\n    ${n.html.slice(0, 200)}\n    ${n.failureSummary ?? ''}`,
              )
              .join('\n')}`,
        );
      expect(serious.join('\n')).toBe('');
    });
  }
}
