import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, test } from '../fixtures/app';
import { pagesFor } from '../pages';

// Local sites Phase 3 plan §3.3 (WP 13.17c): the native services panel against the real core. Starting an instance
// would need its runtime downloaded, so nothing here installs or starts one: the panel lists one row per kind and line
// the core serves, each with its state; an instance with no build for this computer offers neither Install nor Start;
// and Remove with data waits for the id typed, its Cancel changing nothing. Run by the daily dev run only.

/** Skips the test while the core doesn't serve sites.native.* yet. */
async function needNativeCore(core: CoreClient): Promise<void> {
  const served = await core.sites.native.list({}).then(
    () => true,
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.native.*: it needs local sites Phase 3 PR 10.');
}

async function openPanel(page: Page): Promise<void> {
  // UI-12 item 5: the sidebar's ··· menu holds Runtimes, Native services and System integration.
  await page.getByTestId('sites.sidebar.more').click();
  await page.getByTestId('sites.native.open').click();
  await expect(page.getByTestId('sites.native.panel')).toBeVisible();
}

test(
  'lists each instance the core serves, with its state',
  { tag: ['@SITES-17'] },
  async ({ page, core }) => {
    await needNativeCore(core);
    const services = await core.sites.native.list({});
    const { sites } = pagesFor(page);
    await sites.show();
    await openPanel(page);
    for (const service of services) {
      await expect(page.getByTestId(`sites.native.${service.id}`)).toHaveAttribute(
        'data-state',
        service.state,
      );
      if (!service.available) {
        await expect(page.getByTestId(`sites.native.${service.id}.install`)).toHaveCount(0);
        await expect(page.getByTestId(`sites.native.${service.id}.start`)).toHaveCount(0);
      }
    }
  },
);

test(
  'Remove with data waits for the id typed, and its Cancel changes nothing',
  { tag: ['@SITES-17'] },
  async ({ page, core }) => {
    await needNativeCore(core);
    const before = await core.sites.native.list({});
    const installed = before.find((service) => service.state !== 'notInstalled' && service.available);
    test.skip(installed === undefined, 'No native service is installed here.');
    const { sites } = pagesFor(page);
    await sites.show();
    await openPanel(page);
    await page.getByTestId(`sites.native.${installed!.id}.remove`).click();
    await page.getByTestId('sites.native.remove.data').click();
    await expect(page.getByTestId('sites.native.remove.confirm')).toBeDisabled();
    await page.getByTestId('sites.native.remove.cancel').click();
    await expect(page.getByTestId('sites.native.remove.dialog')).toBeHidden();
    expect(await core.sites.native.list({})).toEqual(before);
  },
);
