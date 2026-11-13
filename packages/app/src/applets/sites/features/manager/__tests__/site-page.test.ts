import { afterEach, describe, expect, it, vi } from 'vitest';

import { useManagerUiStore } from '../stores/ui';
import {
  byTestId,
  click,
  menuItem,
  mountSites,
  openMenu,
  showSites,
  textOf,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// UI-6 (UI design pass, board "OutSite"): the site page reads "Running at …" with one notice, "What's running" and
// "What it uses" in words, and a footer line; the ··· menu holds Restart, Share, Compare with the server, Run a branch,
// Tinker and Open the folder; "Logs, requests and details" opens the tabs, and "← name" comes back.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

describe('the site page', () => {
  it('says where the site runs in words, with what runs and what it uses', async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.header.state') === 'Running');
    expect(
      byTestId('sites.header')?.querySelector('[data-slot="page-header-status"]')?.textContent,
    ).toContain('Running at http://shop.localhost:8180');
    expect(textOf('sites.process.web')).toContain('The web server');
    expect(textOf('sites.process.web.state')).toBe('Running');
    await waitFor('sites.overview.uses');
    expect(textOf('sites.overview.uses')).toContain('Its database');
    expect(textOf('sites.overview.footer')).toContain('Logs, requests and details');
  });

  // UI-12 item 7: a process row reads as a sentence with its action; the command, port, uptime and last lines fold
  // under its Details.
  it('says each process as a sentence, with its command under Details', async () => {
    app = await mountSites();
    await showSites(app);
    await until(() => textOf('sites.process.web.state') === 'Running');
    expect(textOf('sites.process.web.summary')).toMatch(/^The web server\s*·\s*Running$/);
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

  it('opens the details from the footer, and comes back to the page', async () => {
    app = await mountSites();
    await showSites(app);
    await click('sites.overview.details');
    await waitFor('sites.tabs.logs');
    expect(byTestId('sites.overview')).toBeNull();
    expect(useManagerUiStore().tab).toBe('logs');
    expect(textOf('sites.tabs.overview')).toBe('← shop');
    await click('sites.tabs.overview');
    await waitFor('sites.overview');
    expect(byTestId('sites.tabs.logs')).toBeNull();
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
