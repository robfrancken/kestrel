import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { pagesFor } from '../pages';
import { userFolder } from './helpers';

// Local sites Phase 3 plan §3.6 (WP 13.22b, SITES-22): simple mode through the real core. A plain PHP site shows one
// Start and, once started, its URL, which answers; Details shows the full view. Needs a real PHP (`php-local`). Run by
// the daily dev run only.

test.use({ requires: ['php-local'] });

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  const item = page.getByTestId(`projects.picker.project.${projectId}`);
  const name = (await item.innerText()).trim();
  await item.click();
  // A Local-only Project has no environment switcher, so the Project's name says the pick took.
  await expect(page.getByTestId('projects.switcher.name')).toHaveText(name);
}

test(
  'simple mode: one Start, then the URL that answers, and Details for the rest',
  { tag: ['@SITES-22'] },
  async ({ page, core, pick }) => {
    const root = path.join(userFolder(), 'simple-blog');
    mkdirSync(path.join(root, 'public'), { recursive: true });
    writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
    writeFileSync(path.join(root, 'public', 'index.php'), "<?php echo 'hello from simple-blog';\n");
    await pick('project', [root]);
    const projectId = (await core.projects.create({ rootPath: root })).id;
    await core.sites.create({ rootPath: root, projectId });
    await core.settings.set({ key: 'sites.simpleMode', value: true });
    await reloadApp(page);
    await activateProject(page, projectId);
    await pagesFor(page).sites.show();

    await expect(page.getByTestId('sites.simple')).toBeVisible();
    await page.getByTestId('sites.simple.start').click();
    const url = page.getByTestId('sites.simple.url');
    await expect(url).toBeVisible({ timeout: 30_000 });
    const [site] = await core.sites.list({ projectId });
    expect(await (await fetch(site!.url ?? site!.directUrl!)).text()).toContain('hello from simple-blog');

    await page.getByTestId('sites.simple.details').click();
    await expect(page.getByTestId('sites.overview')).toBeVisible();
  },
);
