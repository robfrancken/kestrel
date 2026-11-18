import { afterEach, describe, expect, it } from 'vitest';

import {
  click,
  mountSites,
  showSites,
  showTab,
  SITE_IDS,
  textOf,
  until,
  waitFor,
  watchParams,
  type TestApp,
} from './helpers';

// Review of #331 (local sites Phase 3 plan §3.1.3): what the user confirms is what installs. On the mock's
// `sites-nophp` scenario the php rung offers PHP 8.5.8; after its confirmation the app installs exactly that build
// with sites.managed.install, rather than asking the core to pick again through sites.fixCheck.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe('the php rung’s install', () => {
  it('installs the build its confirmation named', async () => {
    app = await mountSites({ scenario: 'sites-nophp' });
    const installs = watchParams(app, 'sites.managed.install');
    const fixes = watchParams(app, 'sites.fixCheck');
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.shop}`);
    await showTab('overview');
    await waitFor('sites.health.php.action');
    expect(textOf('sites.health.php.action')).toBe('Get PHP 8.5.8');
    await click('sites.health.php.action');
    await waitFor('sites.runtimes.confirm.dialog');
    await click('sites.runtimes.confirm');
    await until(() => installs.length > 0);
    expect(installs).toEqual([{ kind: 'php', version: '8.5.8' }]);
    expect(fixes).toEqual([]);
  });
});

// The hunt of 2026-11-18, finding 13: with no PHP, a PHP process's Start says why instead of failing when pressed.
describe('a PHP process with no PHP', () => {
  it('can’t be started, and its Start says why', async () => {
    app = await mountSites({ scenario: 'sites-nophp' });
    const starts = watchParams(app, 'sites.start');
    await showSites(app);
    await click(`sites.sidebar.site.${SITE_IDS.shop}`);
    await showTab('overview');
    const start = await waitFor('sites.process.schedule.start');
    expect(start.getAttribute('aria-disabled')).toBe('true');
    const described = (start.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean);
    expect(described.map((id) => document.getElementById(id)?.textContent ?? '').join(' ')).toContain(
      'No PHP for this site yet',
    );
    start.click();
    await until(() => true);
    expect(starts).toEqual([]);
  });
});
