import AxeBuilder from '@axe-core/playwright';
import { expect } from '@playwright/test';
import { brand } from '@suite/brand';
import { formatDeepLink } from '@suite/contracts';

import { openApp, test, type MockApp } from './_harness';

// Review Phase 3 plan §3.5 (2.73.0, WP 14.19): the Run image dialog on the mock's `sites` scenario. A sites.runImage
// link opens it with its plan (the image by digest, where it's pulled from, the runtime, the port and every env value
// that goes in) and runs nothing; Run image follows pull, start and health after the confirmation. Axe on the plan and
// the run, and a screenshot of the plan to test-results/ for the pull request. The mock pulls nothing.

test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

const serious = async (page: import('@playwright/test').Page): Promise<string[]> => {
  const results = await new AxeBuilder({ page }).include('[data-testid="sites.image.dialog"]').analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
};

test('a sites.runImage link opens the plan, runs nothing, and Run image follows pull, start and health', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openApp(page, app, { scenario: 'sites', settings: { 'labs.projects': true } });
  const link = formatDeepLink(
    {
      commandId: 'sites.runImage',
      project: 'shop',
      env: 'local',
      payload: {
        reference: 'ghcr.io/acme/shop',
        digest: `sha256:${'ab'.repeat(32)}`,
        pullRequest: { number: 7, author: 'ana-dev', fork: false },
      },
    },
    brand.executableName,
  );
  await page.goto(`${app.url}?scenario=sites&link=${encodeURIComponent(link)}`);
  await expect(page.getByTestId('handoffs.sheet')).toBeVisible();
  await expect(page.getByTestId('sites.image.dialog')).toHaveCount(0);
  await page.getByTestId('handoffs.sheet.open').click();

  await expect(page.getByTestId('sites.image.plan')).toBeVisible();
  await expect(page.getByTestId('sites.image.image')).toHaveText('ghcr.io/acme/shop@sha256:abababababab…');
  await expect(page.getByTestId('sites.image.env')).toHaveText('APP_ENV=preview');
  await expect(page.getByTestId('sites.image.warning.secretsWithheld')).toBeVisible();
  expect(await serious(page)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('sites-image-plan.png') });

  await page.getByTestId('sites.image.run').click();
  await page.getByTestId('projects.confirm.run').click();
  await expect(page.getByTestId('sites.image.outcome')).toContainText('The image runs at');
  await expect(page.getByTestId('sites.image.step.health')).toContainText('Done');
  expect(await serious(page)).toEqual([]);
});
