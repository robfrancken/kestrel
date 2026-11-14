import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CoreClient } from '@suite/rpc';
import type { Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { ownRouterPort, userFolder } from './helpers';

// Local sites Phase 3 plan §3.4 (WP 13.18c, SITES-18): sharing a running plain PHP site on the LAN through the real
// core. Cancel shares nothing; Share asks first, then the dialog shows the URL with the key and its QR code. A visitor
// without the key gets 403, the key gets the page, and Stop ends the share. Needs a real PHP (`php-local`) and a private
// IPv4 address on this machine; the core's sites.shares.* (PR 14). Run by the daily dev run only.

test.use({ requires: ['php-local'] });

function plainSite(name: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), `<?php echo 'hello from ${name}';\n`);
  return root;
}

/** Skips the test while the core doesn't serve sites.shares.*, or this machine has no private address to share on. */
async function needLanShare(core: CoreClient): Promise<void> {
  const tools = await core.sites.shares.tools({}).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === 'UNSUPPORTED') return null;
    throw error;
  });
  test.skip(
    tools === null,
    'The core answers UNSUPPORTED for sites.shares.*: it needs local sites Phase 3 PR 14.',
  );
  test.skip(tools!.addresses.length === 0, 'This machine has no private IPv4 address to share on.');
}

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  const item = page.getByTestId(`projects.picker.project.${projectId}`);
  const name = (await item.innerText()).trim();
  await item.click();
  // A Local-only Project has no environment switcher, so the Project's name says the pick took.
  await expect(page.getByTestId('projects.switcher.name')).toHaveText(name);
}

async function runningSite(page: Page, core: CoreClient, pick: PickPaths): Promise<string> {
  // A LAN share listens through the router, which can't take 8180 while the developer's own app holds it.
  await ownRouterPort(core);
  const root = plainSite('shared-blog');
  await pick('project', [root]);
  const projectId = (await core.projects.create({ rootPath: root })).id;
  await reloadApp(page);
  await activateProject(page, projectId);
  const { sites } = pagesFor(page);
  await sites.show();
  await sites.addActiveProject('PHP', { start: true });
  await sites.expectState('Running');
  const [site] = await core.sites.list({ projectId });
  if (!site) throw new Error('The site is missing');
  return site.id;
}

test(
  'a LAN share: Cancel shares nothing; Share asks, the key lets a visitor in, and Stop ends it',
  { tag: ['@SITES-18'] },
  async ({ page, core, pick }) => {
    await needLanShare(core);
    const siteId = await runningSite(page, core, pick);
    const shareOf = async () => (await core.sites.get({ siteId })).share;

    await pagesFor(page).sites.menu('share');
    await expect(page.getByTestId('sites.share.dialog')).toBeVisible();
    await page.getByTestId('sites.share.cancel').click();
    expect(await shareOf()).toBeNull();

    await pagesFor(page).sites.menu('share');
    await page.getByTestId('sites.share.kind.lan').click();
    await page.getByTestId('sites.share.start').click();
    await page.getByTestId('projects.confirm.run').click();
    const shown = page.getByTestId('sites.share.url');
    await expect(shown).toContainText('?share-key=', { timeout: 30_000 });
    await expect(page.getByTestId('sites.share.qr')).toBeVisible();
    const keyed = (await shown.textContent())!.trim();
    const bare = keyed.slice(0, keyed.indexOf('?'));

    expect((await fetch(bare)).status).toBe(403);
    // As a visitor's browser: the key's link redirects to the same address without the key, which then rides in an
    // HttpOnly cookie (plan §3.4, Q12). Node's fetch keeps no cookies, so the test carries it as a browser would.
    const first = await fetch(keyed, { redirect: 'manual' });
    expect(first.status).toBe(302);
    const location = new URL(first.headers.get('location') ?? '', keyed);
    expect(location.search).not.toContain('share-key');
    const setCookie = first.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain('HttpOnly');
    const cookie = setCookie.split(';', 1)[0] ?? '';
    expect(await (await fetch(location, { headers: { cookie } })).text()).toContain('hello from shared-blog');

    await page.getByTestId('sites.share.stop').click();
    await expect(page.getByTestId('sites.header.sharedPill')).toHaveCount(0);
    await expect.poll(async () => (await shareOf())?.state ?? null).not.toBe('on');
  },
);
