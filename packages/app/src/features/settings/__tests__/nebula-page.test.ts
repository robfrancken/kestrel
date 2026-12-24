import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { byTestId, mountSettingsApp, openSettings, waitFor } from './helpers';

// Board SetNebula v2: the database applet's page gives each row its tile, even in a section with its own component
// (History), and numbers their unit.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const row = (key: string) => byTestId(`settings.setting.${key}`);

describe("the database applet's settings page", () => {
  it('gives numbers their unit, and no row a tile', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'grid');
    expect(row('grid.pageSize')?.querySelector('[data-slot="number-unit"]')?.textContent).toBe('rows');
    expect(
      row('connections.connectTimeoutSeconds')?.querySelector('[data-slot="number-unit"]')?.textContent,
    ).toBe('seconds');
    const history = await waitFor('settings.setting.history.retentionDays');
    expect(history.querySelector('[data-slot="icon-tile"]')).toBeNull();
    expect(history.querySelector('[data-slot="number-unit"]')?.textContent).toBe('days');
  });

  it('gives every number field one width and room for a unit, so they end on one edge', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'grid');
    await waitFor('settings.setting.history.maxEntries');
    const keys = ['grid.pageSize', 'query.maxResultRows', 'history.retentionDays', 'history.maxEntries'];
    for (const key of keys) {
      const control = row(key)?.querySelector('input[type="number"]');
      expect(control?.classList.contains('w-24'), key).toBe(true);
      const unit = control?.parentElement?.querySelector('[data-slot="number-unit"]');
      expect(unit?.classList.contains('min-w-14'), key).toBe(true);
    }
    // Without a unit the room stays, empty and out of the accessibility tree.
    const none = row('history.maxEntries')?.querySelector('[data-slot="number-unit"]');
    expect(none?.textContent).toBe('');
    expect(none?.getAttribute('aria-hidden')).toBe('true');
  });
});
