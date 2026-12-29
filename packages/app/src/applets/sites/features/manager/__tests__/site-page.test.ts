import { afterEach, describe, expect, it, vi } from 'vitest';

import { useManagerUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  menuItem,
  mountSites,
  openMenu,
  showSites,
  showTab,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Board OutSite v2: the site page's header shows its state as a badge, its address and its facts as chips, with one
// notice; the tabs are a segmented control, the Overview first, with the processes as cards and what it uses as pills;
// the ··· menu holds Restart, Share, Compare with the server, Run a branch, Tinker and Open the folder.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

describe('the site page', () => {
  it('shows its state as a badge with its address and facts, what runs and what it uses (board OutSite v2)', async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.header.state') === 'Running');
    expect(byTestId('sites.header.state')?.getAttribute('data-tone')).toBe('success');
    expect(textOf('sites.header.url')).toBe('http://shop.localhost:8180');
    // Calm-UI pass: the facts are one quiet line of words, and the header has no tile.
    expect(byTestId('sites.header.kind')?.closest('[data-slot="meta-line"]')).not.toBeNull();
    expect(byTestId('sites.header')?.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(textOf('sites.process.web')).toContain('The web server');
    expect(textOf('sites.process.web.state')).toBe('Running');
    await waitFor('sites.overview.uses');
    expect(textOf('sites.overview.uses')).toContain('Its database');
  });

  // Hunt 7: "What's running" heads the processes only while something runs; a stopped site's cards stand alone.
  it('heads the processes with What’s running only while the site runs', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.blog}`);
    await until(() => textOf('sites.header.state') === 'Stopped');
    await waitFor('sites.process.web');
    expect(byTestId('sites.overview.processes.title')).toBeNull();
    await click('sites.header.start');
    await until(() => textOf('sites.header.state') === 'Running');
    expect(textOf('sites.overview.processes.title')).toBe('What’s running');
  });

  // Hunt 7: the Name hint gives the address as every other place shows it, with the router's port (none on 80).
  it('says the address the name sets with the router’s port', async () => {
    app = await mountSites();
    await showSites(app);
    await showTab('settings');
    expect((await waitFor('sites.settings.name.hint')).textContent?.trim()).toBe(
      'Also sets the site’s address, now shop.localhost:8180.',
    );
    app.unmount();
    app = await mountSites({ settings: { 'sites.routerPort': 80 } });
    await showSites(app);
    await showTab('settings');
    expect((await waitFor('sites.settings.name.hint')).textContent?.trim()).toBe(
      'Also sets the site’s address, now shop.localhost.',
    );
  });

  // Hunt 7, one chip per fact: a plain PHP site's PHP chip already says PHP; a Laravel site keeps its kind's chip.
  it('shows a plain PHP site’s PHP in one chip, with no kind chip beside it', async () => {
    app = await mountSites({ project: null });
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.blog}`);
    await until(() => textOf('sites.header.name') === 'blog');
    expect(textOf('sites.header.php')).toMatch(/^PHP 8\.4\.23 \(/);
    expect(byTestId('sites.header.kind')).toBeNull();
  });

  // Board OutSite v2: a process is a card with its name, its command and port in brief, and its state as a badge; the
  // full command, port, uptime and last lines fold under its Details.
  it('shows each process as a card, with its full command under Details', async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.process.web.state') === 'Running');
    expect(textOf('sites.process.web.summary')).toMatch(/^The web server.*artisan/);
    expect(byTestId('sites.process.web.state')?.getAttribute('data-slot')).toBe('badge');
    expect(byTestId('sites.process.web')?.querySelector('code')).toBeNull();
    expect(byTestId('sites.process.web.port')).toBeNull();
    const toggle = await waitFor('sites.process.web.details.toggle');
    expect(toggle.textContent?.trim()).toBe('Details');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await click('sites.process.web.details.toggle');
    await waitFor('sites.process.web.details');
    expect(byTestId('sites.process.web.details')?.querySelector('code')?.textContent).toContain('artisan');
    expect(textOf('sites.process.web.port')).toMatch(/^:\d+$/);
  });

  it('shows one notice, the first issue with its fix, and counts the checks in the footer', async () => {
    app = await mountSites();
    await showSites(app);
    await waitFor('sites.notice');
    expect(document.querySelectorAll('[data-slot="notice"]')).toHaveLength(1);
    expect(textOf('sites.notice')).toContain('https://shop.test');
    await until(() => /\d+ of \d+ checks pass/.test(textOf('sites.overview.checks')));
    expect(byTestId('sites.health.php')).toBeNull();
    await click('sites.overview.checks');
    await waitFor('sites.health.php');
  });

  it('keeps the secondary actions in the ··· menu, Open the folder among them', async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.header.state') === 'Running');
    expect(byTestId('sites.header.runBranch')).toBeNull();
    await openMenu();
    for (const id of ['restart', 'share', 'runBranch', 'openFolder']) {
      expect(byTestId(`sites.header.${id}`), id).not.toBeNull();
    }
    const reveal = vi.spyOn(app.shell.platform, 'showItemInFolder').mockImplementation(() => undefined);
    await click('sites.header.openFolder');
    expect(reveal).toHaveBeenCalledWith(useManagerUiStore().shown?.rootPath);
  });

  it('counts its recorded requests on the Overview and the Requests tab (board OutSite v2)', async () => {
    app = await mountSites();
    await showSites(app);
    await waitFor('sites.overview.numbers');
    expect(textOf('sites.overview.numbers.perMinute')).toContain('Requests a minute');
    expect(
      byTestId('sites.overview.numbers.perMinute')?.querySelector('[data-slot="sparkline"]'),
    ).not.toBeNull();
    expect(textOf('sites.overview.numbers.errors')).toContain('Errors today (status 400 and up)');
    expect(textOf('sites.overview.numbers.slowest')).toMatch(/\d+ ms/);
    expect(textOf('sites.tabs.requests.count')).toMatch(/^\d+\+?$/);
  });

  it('runs a branch from the sidebar, under the sites', async () => {
    app = await mountSites();
    await showSites(app);
    await click('sites.sidebar.runBranch');
    await waitFor('sites.branch.dialog');
    expect(textOf('sites.branch.dialog')).toContain('Run a branch of shop');
  });

  it('shows its tabs as a segmented control, the Overview first', async () => {
    app = await mountSites();
    await showSites(app);
    await waitFor('sites.overview');
    const list = (await waitFor('sites.tabs.overview')).closest('[data-variant]');
    expect(list?.getAttribute('data-variant')).toBe('segmented');
    const tabs = [...(list?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])].map(
      (tab) => tab.dataset['testid'],
    );
    expect(tabs.slice(0, 5)).toEqual([
      'sites.tabs.overview',
      'sites.tabs.logs',
      'sites.tabs.requests',
      'sites.tabs.services',
      'sites.tabs.recipe',
    ]);
    await showTab('logs');
    expect(useManagerUiStore().tab).toBe('logs');
    expect(byTestId('sites.overview')).toBeNull();
    await showTab('overview');
    await waitFor('sites.overview');
  });

  it('runs a branch from the menu, in the short dialog with its database as cards', async () => {
    app = await mountSites();
    await showSites(app);
    await menuItem('sites.header.runBranch');
    await waitFor('sites.branch.dialog');
    expect(textOf('sites.branch.dialog')).toContain('Run a branch of shop');
    expect(byTestId('sites.branch.database.seed')?.getAttribute('role')).toBe('radio');
    expect(byTestId('sites.branch.database.seed')?.getAttribute('aria-checked')).toBe('true');
    expect(byTestId('sites.branch.database.empty')).toBeNull();
    await click('sites.branch.database.more.toggle');
    await waitFor('sites.branch.database.empty');
  });
});
