import { afterEach, describe, expect, it } from 'vitest';

import { byTestId, click, mountCode, openMenu, until, waitFor, type TestApp } from './helpers';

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

  // B9: the PHP setting's Found PHP lists the PHPs here (code.runtimes); Lerd's wrapper runs code in its container, and
  // says what that means once picked.
  it('picks PHP from the ones found, Lerd’s among them', async () => {
    app = await mountCode();
    await app.shell.commands.execute('settings.open', { section: 'code' });
    const control = 'settings.setting.code.phpBinary.control';
    await openMenu(`${control}.found`);
    const homebrew = await waitFor(`${control}.found.0`);
    expect(homebrew.textContent).toContain('PHP 8.3.12');
    expect(homebrew.textContent).toContain('/opt/homebrew/bin/php');
    expect((await waitFor(`${control}.found.1`)).textContent).toContain('Lerd’s PHP, in its container');
    expect(byTestId(`${control}.lerd`)).toBeNull();
    await click(`${control}.found.1`);
    await until(() => app?.shell.settings.get('code.phpBinary') === '/Users/dev/.local/share/lerd/bin/php');
    expect((await waitFor(`${control}.lerd`)).textContent).toContain('only the folders Lerd shares');
  });
});
