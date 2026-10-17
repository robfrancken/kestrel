/// <reference types="node" />
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { BUILTIN_THEMES } from '@suite/ui-kit/themes';

import { openApp, startMockApp, type MockApp } from '../_harness';
import { SCREENS } from './screens';

// WP 3.6 Task 1 (acceptance criterion 1): axe-core over every main screen in mock mode, reached with data and with
// its menus and dialogs open. Serious and critical violations fail; every violation is listed in the test's
// annotations and recorded in docs/audits/1.0.md. Theming design §7 and design-language design §5: in all thirteen
// built-in themes, each picked for its mode through the settings (crisp: contrast doesn't depend on the shape).

test.describe.configure({ timeout: 120_000 });

const OUT = fileURLToPath(new URL('../../../../../test-results/a11y/axe', import.meta.url));

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

type Shape = 'crisp' | 'soft';

// Every theme at the default (crisp) shape, then Graphite and Graphite Light again at the soft shape (design-language
// D4): the soft shape moves radii and borders, not colours, but the two themes are the ones users start with.
const PAIRS: { theme: string; kind: 'dark' | 'light'; shape: Shape }[] = [
  ...Object.values(BUILTIN_THEMES).map(({ id, kind }) => ({ theme: id, kind, shape: 'crisp' as const })),
  { theme: 'graphite', kind: 'dark', shape: 'soft' },
  { theme: 'graphite-light', kind: 'light', shape: 'soft' },
];

for (const { theme, kind, shape } of PAIRS) {
  for (const screen of SCREENS) {
    const label = shape === 'crisp' ? theme : `${theme}, ${shape}`;
    test(`axe: ${screen.name} (${label})`, async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
      const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
      await openApp(page, app, {
        scenario: screen.scenario,
        settings: { ...screen.settings, 'appearance.theme': kind, [pick]: theme, 'appearance.shape': shape },
      });
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('html')).toHaveClass(kind === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      await screen.open(page);
      const results = await new AxeBuilder({ page }).analyze();
      // Every violation, whatever its impact, for the audit (docs/audits/1.0.md).
      const file = `${screen.name.replace(/[^a-z0-9]+/gi, '-')}-${theme}${shape === 'soft' ? '-soft' : ''}.json`;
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
