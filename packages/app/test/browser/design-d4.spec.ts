import { expect, test, type Page } from '@playwright/test';

import { openApp, runFromPalette, startMockApp, type MockApp } from './_harness';
import {
  cell,
  openConnection,
  openProductionConfirmation,
  openProjectOverview,
  openSqlite,
  openTable,
  PROD_EU,
  runQuery,
} from './a11y/screens';

// Design-language D4 (the applet pass): the main screens in Graphite and Graphite Light, crisp and soft. Each test
// asserts the screen's key element, then saves <screen>-<theme>-<shape>.png to test-results/ for the pull request.

test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(async () => {
  app = await startMockApp();
});
test.afterAll(async () => {
  await app.close();
});

interface Scene {
  name: string;
  scenario?: string;
  settings?: Record<string, unknown>;
  /** Reaches the screen and returns once its key element shows. */
  open(page: Page): Promise<void>;
}

const SCENES: Scene[] = [
  {
    name: 'welcome',
    open: (page) => expect(page.getByTestId('connections.welcome')).toBeVisible(),
  },
  {
    name: 'query-production',
    open: async (page) => {
      await openConnection(page, 'prod-eu', PROD_EU);
      await runQuery(page, 'SELECT * FROM orders;');
      await expect(page.getByTestId('shared.environmentBadge.production').first()).toBeVisible();
    },
  },
  {
    name: 'table-browser',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await cell(page, 1).nth(1).click();
      await expect(page.locator('[data-row="1"]').first()).toBeVisible();
    },
  },
  {
    name: 'structure',
    open: async (page) => {
      await openSqlite(page);
      await openTable(page, 'customers');
      await page.getByTestId('tableBrowser.toolbar.structure').click();
      await expect(page.getByTestId('structure.loaded')).toBeAttached();
    },
  },
  { name: 'safety-confirmation', open: openProductionConfirmation },
  {
    name: 'open-anything',
    open: async (page) => {
      await openSqlite(page);
      await page.keyboard.press('ControlOrMeta+P');
      await expect(page.getByTestId('openAnything.input')).toBeFocused();
      await page.keyboard.type('cust');
      await expect(page.locator('[data-testid^="openAnything.item."]').first()).toBeVisible();
    },
  },
  {
    name: 'settings-appearance',
    open: async (page) => {
      await runFromPalette(page, 'Open settings');
      await page.getByTestId('settings.sections.appearance').click();
      await expect(page.getByTestId('settings.section.appearance')).toBeVisible();
    },
  },
  {
    name: 'settings-general',
    open: async (page) => {
      await runFromPalette(page, 'Open settings');
      await page.getByTestId('settings.sections.general').click();
      await expect(page.getByTestId('settings.section.general')).toBeVisible();
    },
  },
  {
    name: 'project-overview',
    scenario: 'projects',
    settings: { 'labs.projects': true },
    open: async (page) => {
      await openProjectOverview(page);
      // The healthy project, with its three environments (the list opens on the first, a broken file).
      await page
        .locator('[data-testid^="projects.overview.project."]')
        .filter({ hasText: /^\s*shop\s*$/ })
        .click();
      await expect(page.getByTestId('projects.overview.name')).toHaveText('shop');
    },
  },
];

for (const [theme, kind] of [
  ['graphite', 'dark'],
  ['graphite-light', 'light'],
] as const) {
  for (const shape of ['crisp', 'soft'] as const) {
    for (const scene of SCENES) {
      test(`${scene.name} (${theme}, ${shape})`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.emulateMedia({ colorScheme: kind, reducedMotion: 'reduce' });
        const pick = kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme';
        await openApp(page, app, {
          scenario: scene.scenario,
          settings: {
            ...scene.settings,
            'appearance.theme': kind,
            [pick]: theme,
            'appearance.shape': shape,
          },
        });
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await scene.open(page);
        await page.screenshot({ path: testInfo.outputPath(`${scene.name}-${theme}-${shape}.png`) });
      });
    }
  }
}
