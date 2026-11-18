import { mkdirSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';

import type { CoreClient } from '@suite/rpc';
import type { ElectronApplication, Page } from '@playwright/test';

import { expect, reloadApp, test } from '../fixtures/app';
import { reconnectingCoreClient } from '../fixtures/core-client';
import type { PickPaths } from '../fixtures/dialogs';
import { pagesFor } from '../pages';
import { closeApp, httpGet, launchWith, ownRouterPort, pathPicker, userFolder } from './helpers';

// Local sites design §12 "e2e" (WP 13.5): a Project on a plain PHP folder → Add site → Start → the URL answers
// (fetched by the test) and the request line shows in the log → Restart → the child killed from the test is restarted
// and its restart count goes up → Stop frees the port. Then quitting with sites.stopOnQuit off leaves the site
// running, a relaunch picks it up again, and quitting with it on leaves the port free. Needs a real PHP 8.1 or later
// on this machine (`php-local`), not a wrapper that runs it in a container, and the core's sites.* (WP 13.3): until
// that core is in, it answers UNSUPPORTED and the tests skip.

test.use({ requires: ['php-local'] });

/** A plain PHP site (composer.json, public/index.php) in the test's user folder; its page says hello by name. */
function plainSite(name: string): string {
  const root = path.join(userFolder(), name);
  mkdirSync(path.join(root, 'public'), { recursive: true });
  writeFileSync(path.join(root, 'composer.json'), `${JSON.stringify({ require: { php: '>=8.1' } })}\n`);
  writeFileSync(path.join(root, 'public', 'index.php'), `<?php echo 'hello from ${name}';\n`);
  return root;
}

/** Skips the test while the core doesn't serve sites.* yet (WP 13.3 answers it; before it, UNSUPPORTED). */
async function needSitesCore(core: CoreClient): Promise<void> {
  const served = await core.sites.runtimes({}).then(
    () => true,
    // The client rejects with the core's SuiteError, a plain object with a `code`.
    (error: unknown) => (error as { code?: unknown } | null)?.code !== 'UNSUPPORTED',
  );
  test.skip(!served, 'The core answers UNSUPPORTED for sites.*: it needs WP 13.3.');
}

/** A Project on the folder, picked as the user does (ROB-121); it starts with one Local environment. */
async function seedProject(core: CoreClient, pick: PickPaths, root: string): Promise<string> {
  await pick('project', [root]);
  return (await core.projects.create({ rootPath: root })).id;
}

async function activateProject(page: Page, projectId: string): Promise<void> {
  await page.getByTestId('projects.picker.trigger').click();
  const item = page.getByTestId(`projects.picker.project.${projectId}`);
  const name = (await item.innerText()).trim();
  await item.click();
  // A Local-only Project has no environment switcher, so the Project's name says the pick took.
  await expect(page.getByTestId('projects.switcher.name')).toHaveText(name);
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

/**
 * Kills a site process and everything it started, as a crash would: on macOS and Linux the core spawns each process in
 * a group of its own (`spawnInGroup`), so its PHP server workers go with it; on Windows the process itself.
 */
function killProcess(pid: number): void {
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

/** Quits as the user does (Mod+Q), which runs the core's close hooks, rather than closing the window. */
async function quit(app: ElectronApplication): Promise<void> {
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app: electron }) => electron.quit());
  await closed;
}

/** The web process of a site, as the core reports it now. */
async function webProcess(core: CoreClient, siteId: string) {
  return (await core.sites.get({ siteId })).runtime.processes['web'] ?? null;
}

test(
  'a plain PHP site: add, start, serve, log, restart, restart after a kill, stop',
  { tag: ['@SITES-1', '@SITES-3', '@SITES-4', '@SITES-5'] },
  async ({ page, core, pick }) => {
    await needSitesCore(core);
    const root = plainSite('blog');
    const projectId = await seedProject(core, pick, root);
    const pids = new Set<number>();
    try {
      await reloadApp(page);
      await activateProject(page, projectId);
      const { sites } = pagesFor(page);
      await sites.show();
      await sites.addActiveProject('PHP');
      await expect(sites.name).toHaveText('blog');
      const [site] = await core.sites.list({ projectId });
      if (!site) throw new Error('The site is missing');
      const running = async (): Promise<number | null> => {
        const web = await webProcess(core, site.id);
        if (web?.state !== 'running' || web.pid === null) return null;
        pids.add(web.pid);
        return web.pid;
      };

      // The router starts with the first running site, on a port of this test's own (8180 may be the developer's).
      // While it listens, the header shows the site's router address, <slug>.localhost on its port (§7.2,
      // sites/running.md); the router maps that Host to the site, so the request goes to 127.0.0.1 with it.
      const routerPort = await ownRouterPort(core);
      await sites.start.click();
      await sites.expectState('Running');
      const host = `${site.slug}.localhost:${routerPort}`;
      await expect(sites.url).toHaveText(`http://${host}`);
      expect((await httpGet(`http://127.0.0.1:${routerPort}/`, host)).body).toContain('hello from blog');
      await sites.tab('logs');
      await expect(sites.logView).toContainText('GET /');

      // Restart replaces the process: wait for the new one, not the pill, which reads Running throughout.
      await sites.tab('overview');
      await expect.poll(running, { timeout: 30_000 }).not.toBeNull();
      const first = await running();
      await sites.menu('restart');
      await expect.poll(running, { timeout: 30_000 }).not.toBe(first);
      await expect.poll(running).not.toBeNull();

      // Killed from outside, as a crash: the supervisor starts it again and counts the restart.
      const before = await webProcess(core, site.id);
      if (!before?.pid) throw new Error('The web process has no pid');
      killProcess(before.pid);
      await expect
        .poll(async () => (await webProcess(core, site.id))?.restarts, { timeout: 30_000 })
        .toBe(before.restarts + 1);
      await expect.poll(running, { timeout: 30_000 }).not.toBeNull();
      await sites.expectState('Running');
      await sites.showProcessDetails('web');
      await expect(sites.process('web', 'restarts')).toBeVisible();

      const port = (await webProcess(core, site.id))?.port ?? 0;
      await sites.stop.click();
      await sites.expectState('Stopped');
      await expect.poll(() => listening(port), { timeout: 10_000 }).toBe(false);
      pids.clear();
    } finally {
      // A failed run mustn't leave PHP serving on the machine.
      for (const pid of pids) killProcess(pid);
    }
  },
);

test(
  'a site left running with Stop sites on quit off is found again after a relaunch; quitting with it on stops it',
  { tag: ['@SITES-5'] },
  async ({ dataDir }) => {
    const appDir = path.join(dataDir, 'relaunch');
    const root = plainSite('notes');
    let pid: number | null = null;
    let port = 0;
    try {
      let running = await launchWith(appDir);
      let projectId = '';
      let siteId = '';
      try {
        const core = reconnectingCoreClient(running.page);
        await needSitesCore(core);
        projectId = await seedProject(core, pathPicker(running.app, running.page), root);
        siteId = (await core.sites.create({ rootPath: root, projectId })).id;
        await core.sites.start({ siteId });
        await expect
          .poll(async () => (await webProcess(core, siteId))?.state, { timeout: 30_000 })
          .toBe('running');
        const web = await webProcess(core, siteId);
        pid = web?.pid ?? null;
        port = web?.port ?? 0;
        // Only now, with the pid known: a run that fails before this quits with sites stopped.
        await core.settings.set({ key: 'sites.stopOnQuit', value: false });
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
        const core = reconnectingCoreClient(running.page);
        // The same process, found again: its pid and port. The header shows the site's URL, the router's
        // <slug>.localhost one while the router listens (§7.2), so the direct address is the core's directUrl.
        expect(await webProcess(core, siteId)).toMatchObject({ state: 'running', pid, port });
        const site = await core.sites.get({ siteId });
        expect(site.directUrl).toBe(`http://127.0.0.1:${port}`);
        await expect(sites.url).toHaveText(site.url ?? '');
        await core.settings.set({ key: 'sites.stopOnQuit', value: true });
        core.close();
      } finally {
        await quit(running.app).catch(() => closeApp(running.app));
      }
      await expect.poll(() => listening(port), { timeout: 10_000 }).toBe(false);
      pid = null;
    } finally {
      // A failed run mustn't leave PHP serving on the machine.
      if (pid !== null) killProcess(pid);
    }
  },
);
