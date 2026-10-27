import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

import { leaveHome, test, type MockApp } from './_harness';

// Capture and snapshot design §10.2, §13 and §16.4 (WP 13.19c, workflow 11, XFER-5) in a real browser on the mock
// core: the hand-off database.cloneTables opens the clone dialog with the plan, and nothing runs on arrival: the
// masking table, the columns to check by hand, what masking doesn't promise, and the steps as text. A Project's
// overview will hand it over; until then the test runs the hand-off through the shell, as it will.

test.describe.configure({ timeout: 90_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const SHOP = '0191f0a0-0000-7000-8000-00000000b001';

type TestWindow = Window & {
  __cloneTest: { shell: { commands: { execute(id: string, args?: unknown): Promise<unknown> } } };
};

/** The app on the projects scenario, with its shell on window.__cloneTest. */
async function openTestApp(page: Page, errors: string[]): Promise<void> {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // The dev server's HMR socket can't connect to a document served through page.route; that's not the app.
    if (message.type() === 'error' && !/WebSocket connection to|\[vite\]/.test(message.text()))
      errors.push(message.text());
  });
  await page.route(
    (url) => url.pathname === '/' || url.pathname === '/index.html',
    async (route) => {
      const response = await route.fetch();
      const html = (await response.text()).replace(
        /<script type="module" src="[^"]*main\.ts"><\/script>/,
        `<script type="module">
          import '/src/styles.css';
          import { mountApp } from '/src/index.ts';
          window.__cloneTest = await mountApp('#app');
        </script>`,
      );
      await route.fulfill({ response, body: html });
    },
  );
  await page.goto(`${app.url}?scenario=projects`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('shell.root')).toBeVisible();
  await leaveHome(page);
  await page.waitForFunction(() => '__cloneTest' in window);
}

test('shows a masked clone’s plan before anything runs', async ({ page }, testInfo) => {
  const errors: string[] = [];
  await openTestApp(page, errors);
  await page.evaluate(
    ({ projectId }) =>
      (window as unknown as TestWindow).__cloneTest.shell.commands.execute('database.cloneTables', {
        projectId,
        payload: { fromEnv: 'staging', toEnv: 'local', tables: ['customers', 'orders'], masking: 'project' },
      }),
    { projectId: SHOP },
  );

  const dialog = page.getByTestId('clone.dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('clone.source')).toContainText('Staging');
  await expect(page.getByTestId('clone.masking.row').first()).toBeVisible();
  await expect(page.getByTestId('clone.limits')).toContainText('not anonymisation for compliance');
  await page.getByTestId('clone.stepsToggle').click();
  await expect(page.getByTestId('clone.step').first()).toBeVisible();
  await expect(page.getByTestId('clone.apply')).toBeEnabled();

  const results = await new AxeBuilder({ page }).include('[data-testid="clone.dialog"]').analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('clone.png') });

  await page.getByTestId('clone.cancel').click();
  await expect(dialog).toHaveCount(0);
  expect(errors).toEqual([]);
});
