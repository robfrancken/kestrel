import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { userFolder } from './helpers';

// Local sites Phase 3 plan §3.1 (WP 13.15c): the runtimes panel and the install actions against the real core. An
// install from a loopback manifest is out of reach here, so nothing is downloaded: the panel lists the manifest's
// runtimes with their size, host and licence, Install asks first and its Cancel downloads nothing, Settings' Get PHP
// opens the panel, and on a machine with no PHP the php rung's action asks the same question. Until the core serves
// sites.managed.* (local sites Phase 3 PR 3) it answers UNSUPPORTED and the tests skip. Run by the daily dev run only.

/** A plain PHP site (composer.json, public/index.php) in the test's user folder. */
function plainSite(name: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), `<?php echo 'hello from ${name}';\n`);
  return root;
}

/** Skips the test while the core doesn't serve sites.managed.* yet. */
async function needManagedCore(core: CoreClient): Promise<void> {
  const served = await core.sites.managed.list({}).then(
    () => true,
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.managed.*: it needs local sites Phase 3 PR 3.');
}

async function openRuntimes(page: Page): Promise<void> {
  // UI-12 item 5: the sidebar's ··· menu holds Runtimes, Native services and System integration.
  await page.getByTestId('sites.sidebar.more').click();
  await page.getByTestId('sites.runtimes.open').click();
  await expect(page.getByTestId('sites.runtimes.panel')).toBeVisible();
}

test(
  'the panel lists the manifest’s runtimes, and Install asks first: its Cancel downloads nothing',
  { tag: ['@SITES-15'] },
  async ({ page, core }) => {
    await needManagedCore(core);
    const { sites } = pagesFor(page);
    await sites.show();
    await openRuntimes(page);
    const available = (await core.sites.managed.list({})).find(
      (runtime) => runtime.kind === 'php' && runtime.state === 'available',
    );
    test.skip(available === undefined, 'Every PHP the manifest lists is installed already.');
    const row = page.getByTestId(`sites.runtimes.row.php-${available!.version}`);
    await expect(row).toContainText(available!.host);
    await expect(row).toContainText(available!.licence);
    await page.getByTestId(`sites.runtimes.row.php-${available!.version}.install`).click();
    const dialog = page.getByTestId('sites.runtimes.confirm.dialog');
    await expect(dialog).toContainText(available!.host);
    await expect(page.getByTestId('sites.runtimes.confirm')).toBeFocused();
    await page.getByTestId('sites.runtimes.confirm.cancel').click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId(`sites.runtimes.row.php-${available!.version}.install`)).toBeVisible();
    await expect(page.getByTestId(`sites.runtimes.row.php-${available!.version}.progress`)).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sites.runtimes.panel')).toBeHidden();
  },
);

test(
  'Settings’ Get PHP opens the panel, and with no PHP the php rung asks before it installs',
  { tag: ['@SITES-15'] },
  async ({ page, core, pick }) => {
    await needManagedCore(core);
    const root = plainSite('shop');
    await pick('project', [root]);
    const projectId = (await core.projects.create({ rootPath: root })).id;
    await reloadApp(page);
    await page.getByTestId('projects.picker.trigger').click();
    const item = page.getByTestId(`projects.picker.project.${projectId}`);
    const name = (await item.innerText()).trim();
    await item.click();
    // A Local-only Project has no environment switcher, so the Project's name says the pick took.
    await expect(page.getByTestId('projects.switcher.name')).toHaveText(name);
    const { sites } = pagesFor(page);
    await sites.show();
    await sites.addActiveProject('PHP');
    await sites.tab('settings');
    await page.getByTestId('sites.settings.getPhp').click();
    await expect(page.getByTestId('sites.runtimes.panel')).toBeVisible();
    await page.keyboard.press('Escape');

    const { php } = await core.sites.runtimes({});
    test.skip(php.length > 0, 'This machine has a PHP, so the php rung is ok and has no install action.');
    await sites.tab('overview');
    const action = page.getByTestId('sites.health.php.action');
    await expect(action).toHaveText(/^Get PHP /);
    await action.click();
    await expect(page.getByTestId('sites.runtimes.confirm.dialog')).toBeVisible();
    await page.getByTestId('sites.runtimes.confirm.cancel').click();
    await expect(page.getByTestId('sites.runtimes.confirm.dialog')).toBeHidden();
  },
);
