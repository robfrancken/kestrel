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
  it('gives numbers their unit and every row its tile', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'grid');
    expect(row('grid.pageSize')?.querySelector('[data-slot="number-unit"]')?.textContent).toBe('rows');
    expect(
      row('connections.connectTimeoutSeconds')?.querySelector('[data-slot="number-unit"]')?.textContent,
    ).toBe('seconds');
    const history = await waitFor('settings.setting.history.retentionDays');
    expect(history.querySelector('[data-slot="setting-row-lead"] [data-slot="icon-tile"]')).not.toBeNull();
    expect(history.querySelector('[data-slot="number-unit"]')?.textContent).toBe('days');
  });
});
