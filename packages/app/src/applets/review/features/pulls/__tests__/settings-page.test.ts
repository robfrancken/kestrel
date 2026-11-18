import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, mountReview, settle, waitFor, type TestApp } from './helpers';

// Board SetAirlock v2: Sessions, Pull requests and Evidence as cards; "Sessions start in" as QA, Design and Product
// cards; units in grey. No row or heading has an icon (UI design pass, "Icon tiles: only where they carry meaning").

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const BASE = 'settings.setting.review.mode.control';

describe("the review applet's settings page", () => {
  it('picks how sessions start from three cards, in its own cards, with no icons on rows or headings', async () => {
    app = await mountReview();
    await app.shell.commands.execute('settings.open', { section: 'review' });
    const section = await waitFor('settings.section.review');
    const headings = [...section.querySelectorAll('h3, h4')].map((h) => h.textContent?.trim());
    expect(headings).toEqual(expect.arrayContaining(['Sessions', 'Pull requests', 'Evidence']));
    expect(byTestId(`${BASE}.qa`)?.closest('[data-slot="radio-card"]')?.textContent).toContain(
      'Steps and findings',
    );
    expect(byTestId(`${BASE}.qa`)?.getAttribute('aria-checked')).toBe('true');
    byTestId(`${BASE}.design`)?.click();
    await settle();
    expect(app.shell.settings.get('review.mode')).toBe('design');
    expect(
      byTestId('settings.setting.review.refreshMinutes')?.querySelector('[data-slot="number-unit"]')
        ?.textContent,
    ).toBe('min');
    expect(section.querySelectorAll('[data-slot="setting-row"] [data-slot="icon-tile"]')).toHaveLength(0);
    expect(section.querySelectorAll('h3 svg, h4 svg')).toHaveLength(0);
  });
});
