import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { userFolder } from './helpers';

// Capture and snapshot design §8.4 (WP 13.20e, SITES-20): the request inspector against the real core. A plain PHP
// site started and opened through the router is recorded: its request shows in the Requests tab with its status, the
// app side isn't offered (not Laravel), and Clear empties the list. Needs a real PHP (`php-local`) and the router
// listening; the core's capture.* (WP 13.20d). Run by the daily dev run only.

test.use({ requires: ['php-local'] });

function plainSite(name: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), `<?php echo 'hello from ${name}';\n`);
  return root;
}

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${projectId}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toContainText('Local');
}

async function runningSite(
  page: Page,
  core: CoreClient,
  pick: PickPaths,
): Promise<{ siteId: string; url: string }> {
  const root = plainSite('recorded-blog');
  await pick('project', [root]);
  const projectId = (await core.projects.create({ rootPath: root })).id;
  await reloadApp(page);
  await activateProject(page, projectId);
  const { sites } = pagesFor(page);
  await sites.show();
  await sites.addActiveProject('PHP', { start: true });
  await sites.expectState('Running');
  const [site] = await core.sites.list({ projectId });
  if (!site?.url) throw new Error('The site has no URL');
  return { siteId: site.id, url: site.url };
}

test(
  'a request through the router shows in the Requests tab, and Clear empties it',
  { tag: ['@SITES-20'] },
  async ({ page, core, pick }) => {
    const { siteId, url } = await runningSite(page, core, pick);
    test.skip(url.includes('127.0.0.1'), 'The router isn’t listening here, so nothing is recorded.');

    expect(await (await fetch(url)).text()).toContain('hello from recorded-blog');
    await page.getByTestId('sites.tabs.requests').click();
    const home = page.locator('[data-testid^="sites.requests.row."][data-path="/"]');
    await expect(home).toBeVisible({ timeout: 15_000 });
    await expect(home).toContainText('200');
    await expect(page.getByTestId('sites.requests.unsupported')).toBeVisible();
    await expect(page.getByTestId('sites.requests.recordApp')).toHaveCount(0);

    await page.getByTestId('sites.requests.clear').click();
    await expect(home).toHaveCount(0);
    expect((await core.capture.requests.list({ siteId })).items).toEqual([]);
  },
);
