import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, mountCode, waitFor, type TestApp } from './helpers';

// Board SetComet v2: the code applet's settings in three cards, Running code, Past runs and the queries a run makes,
// with units and short labels.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

describe("the code applet's settings page", () => {
  it('groups its settings in three cards, with units', async () => {
    app = await mountCode();
    await app.shell.commands.execute('settings.open', { section: 'code' });
    const section = await waitFor('settings.section.code');
    const headings = [...section.querySelectorAll('h3, h4')].map((h) => h.textContent?.trim());
    expect(headings).toEqual(expect.arrayContaining(['Running code', 'Past runs', 'Queries a run makes']));
    const limit = byTestId('settings.setting.code.timeoutSeconds');
    expect(limit?.textContent).toContain('Time limit');
    expect(limit?.querySelector('[data-slot="number-unit"]')?.textContent).toBe('seconds');
    expect(
      byTestId('settings.setting.code.lens.slowQueryMs')?.querySelector('[data-slot="number-unit"]')
        ?.textContent,
    ).toBe('ms');
  });
});
