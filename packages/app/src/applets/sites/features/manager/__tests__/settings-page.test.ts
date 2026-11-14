import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, mountSites, waitFor, type TestApp } from './helpers';

// Board SetOutpost v2: Sites and Branches as cards, the ports and container runtime under More, and the requests'
// numbers with their units.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe("the sites applet's settings page", () => {
  it('groups the sites settings, folds the ports, and gives numbers their units', async () => {
    app = await mountSites();
    await app.shell.commands.execute('settings.open', { section: 'sites' });
    const section = await waitFor('settings.section.sites');
    const headings = [...section.querySelectorAll('h3, h4')].map((h) => h.textContent?.trim());
    expect(headings).toEqual(expect.arrayContaining(['Sites', 'Branches']));
    expect(byTestId('settings.section.sites.more.toggle')?.textContent).toContain('Router port');
    expect(byTestId('settings.setting.sites.routerPort')).toBeNull();
    expect(
      byTestId('settings.setting.sites.idleMinutes')?.querySelector('[data-slot="number-unit"]')?.textContent,
    ).toBe('min');
    expect(
      byTestId('settings.setting.capture.retentionHours')?.querySelector('[data-slot="number-unit"]')
        ?.textContent,
    ).toBe('hours');
  });
});
