import { mkdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';

import type { CoreClient } from '@suite/rpc';
import type { ElectronApplication, Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { closeApp, launchWith, pathPicker, userFolder } from './helpers';

// Local sites design §12 "e2e" (WP 13.5): a Project on a plain PHP folder → Add site → Start → the URL answers
// (fetched by the test) and the request line shows in the log → Restart → the child killed from the test is restarted
// and its restart count goes up → Stop frees the port. Then quitting with sites.stopOnQuit off leaves the site
// running, a relaunch picks it up again, and quitting with it on leaves the port free. Needs a real PHP 8.1 or later
// on this machine (`php-local`), not a wrapper that runs it in a container.

test.use({ requires: ['php-local'] });

/** A plain PHP site (composer.json, public/index.php) in the test's user folder; its page says hello by name. */
function plainSite(name: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), `<?php echo 'hello from ${name}';\n`);
  return root;
}

/** A Project on the folder, picked as the user does (ROB-121); it starts with one Local environment. */
async function seedProject(core: CoreClient, pick: PickPaths, root: string): Promise<string> {
  await pick('project', [root]);
  return (await core.projects.create({ rootPath: root })).id;
}

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  await page.getByTestId(`projects.picker.project.${projectId}`).click();
  await expect(page.getByTestId('projects.environment.trigger')).toContainText('Local');
}

/** Whether anything accepts a TCP connection on 127.0.0.1:port. */
function listening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/** Quits as the user does (Mod+Q), which runs the core's close hooks, rather than closing the window. */
async function quit(app: ElectronApplication): Promise<void> {
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app: electron }) => electron.quit());
  await closed;
}

test('a plain PHP site: add, start, serve, log, restart, restart after a kill, stop', async ({
  page,
  core,
  pick,
}) => {
  const root = plainSite('blog');
  const projectId = await seedProject(core, pick, root);
  await reloadApp(page);
  await activateProject(page, projectId);
  const { sites } = pagesFor(page);
  await sites.show();
  await sites.addActiveProject('PHP');
  await expect(sites.name).toHaveText('blog');

  await sites.start.click();
  await sites.expectState('Running');
  const url = (await sites.url.textContent())?.trim() ?? '';
  expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(await (await fetch(url)).text()).toContain('hello from blog');
  await sites.tab('logs').click();
  await expect(sites.logView).toContainText('GET /');

  await sites.tab('overview').click();
  await sites.restart.click();
  await sites.expectState('Running');
  const [site] = await core.sites.list({ projectId });
  if (!site) throw new Error('The site is missing');
  const web = async () => (await core.sites.get({ siteId: site.id })).runtime.processes['web'];
  const before = await web();
  if (!before?.pid) throw new Error('The web process has no pid');
  // Killed from outside, as a crash: the supervisor starts it again and counts the restart.
  process.kill(before.pid, 'SIGKILL');
  await expect.poll(async () => (await web())?.restarts, { timeout: 30_000 }).toBe(before.restarts + 1);
  await sites.expectState('Running');
  await expect(sites.process('web', 'restarts')).toBeVisible();

  const port = Number(new URL((await sites.url.textContent())?.trim() ?? url).port);
  await sites.stop.click();
  await sites.expectState('Stopped');
  await expect.poll(() => listening(port), { timeout: 10_000 }).toBe(false);
});

test('a site left running with Stop sites on quit off is found again after a relaunch; quitting with it on stops it', async ({
  dataDir,
}) => {
  const appDir = path.join(dataDir, 'relaunch');
  const root = plainSite('notes');
  let pid: number | null = null;
  let port = 0;
  try {
    let running = await launchWith(appDir);
    let siteId = '';
    let projectId = '';
    try {
      const core = reconnectingCoreClient(running.page);
      projectId = await seedProject(core, pathPicker(running.app, running.page), root);
      await core.settings.set({ key: 'sites.stopOnQuit', value: false });
      siteId = (await core.sites.create({ rootPath: root, projectId })).id;
      await core.sites.start({ siteId });
      await expect
        .poll(async () => (await core.sites.get({ siteId })).runtime.state, { timeout: 30_000 })
        .toBe('running');
      const web = (await core.sites.get({ siteId })).runtime.processes['web'];
      pid = web?.pid ?? null;
      port = web?.port ?? 0;
      core.close();
    } finally {
      await quit(running.app).catch(() => closeApp(running.app));
    }
    expect(await listening(port)).toBe(true);

    running = await launchWith(appDir);
    try {
      await activateProject(running.page, projectId);
      const { sites } = pagesFor(running.page);
      await sites.show();
      await expect(sites.name).toHaveText('notes');
      await sites.expectState('Running');
      await expect(sites.url).toHaveText(`http://127.0.0.1:${port}`);
      const core = reconnectingCoreClient(running.page);
      await core.settings.set({ key: 'sites.stopOnQuit', value: true });
      core.close();
    } finally {
      await quit(running.app).catch(() => closeApp(running.app));
    }
    await expect.poll(() => listening(port), { timeout: 10_000 }).toBe(false);
    pid = null;
  } finally {
    // A failed run mustn't leave PHP serving on the machine.
    if (pid !== null) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Already gone.
      }
    }
  }
});
