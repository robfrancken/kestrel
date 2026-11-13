import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';

// Local sites Phase 3 plan §3.2 (WP 13.16e): the System integration panel against the real core. A system change
// would change the machine the tests run on (its resolver, its certificate trust, its ports), so nothing here turns
// one on: each row's Preview shows its steps and changes nothing, and Turn on asks first, its Cancel changing nothing
// either. Until the core serves sites.system.* (local sites Phase 3 PR 7) it answers UNSUPPORTED and the tests skip.
// Run by the daily dev run only.

/** Skips the test while the core doesn't serve sites.system.* yet. */
async function needSystemCore(core: CoreClient): Promise<void> {
  const served = await core.sites.system.list({}).then(
    () => true,
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.system.*: it needs local sites Phase 3 PR 7.');
}

async function openPanel(page: Page): Promise<void> {
  // UI-12 item 5: the sidebar's ··· menu holds Runtimes, Native services and System integration.
  await page.getByTestId('sites.sidebar.more').click();
  await page.getByTestId('sites.system.open').click();
  await expect(page.getByTestId('sites.system.panel')).toBeVisible();
  await expect(page.getByTestId('sites.system.testNames.state')).toBeVisible();
}

test(
  'each row’s Preview shows its steps and changes nothing',
  { tag: ['@SITES-16'] },
  async ({ page, core }) => {
    await needSystemCore(core);
    const before = await core.sites.system.list({});
    const { sites } = pagesFor(page);
    await sites.show();
    await openPanel(page);
    for (const change of before) {
      const preview = page.getByTestId(`sites.system.${change.kind}.preview`);
      // Where ports need no system change, the row is a toggle: it has no Preview.
      if ((await preview.count()) === 0) continue;
      await preview.click();
      const dialog = page.getByTestId('sites.system.dialog');
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId(`sites.system.dialog.${change.kind}`)).toBeVisible();
      // HTTPS's Turn on names the root by SHA-256 and SHA-1, the thumbprint Windows' own prompt shows.
      if (change.kind === 'caTrust' && change.state === 'off')
        await expect(page.getByTestId('sites.system.dialog.certificate')).toContainText('SHA-1');
      await expect(page.getByTestId('sites.system.dialog.confirm')).toHaveCount(0);
      await page.getByTestId('sites.system.dialog.cancel').click();
      await expect(dialog).toBeHidden();
    }
    expect(await core.sites.system.list({})).toEqual(before);
  },
);

test('Turn on asks first, and its Cancel changes nothing', { tag: ['@SITES-16'] }, async ({ page, core }) => {
  await needSystemCore(core);
  const before = await core.sites.system.list({});
  const names = before.find((change) => change.kind === 'testNames');
  test.skip(names?.state !== 'off', '.test names are already on here.');
  const { sites } = pagesFor(page);
  await sites.show();
  await openPanel(page);
  await page.getByTestId('sites.system.testNames.apply').click();
  await expect(page.getByTestId('sites.system.dialog.step.0')).toBeVisible();
  await page.getByTestId('sites.system.dialog.cancel').click();
  await expect(page.getByTestId('sites.system.dialog')).toBeHidden();
  await expect(page.getByTestId('sites.system.testNames')).toHaveAttribute('data-state', 'off');
  expect(await core.sites.system.list({})).toEqual(before);
});
