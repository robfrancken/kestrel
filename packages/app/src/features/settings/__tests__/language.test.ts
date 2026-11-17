import { PSEUDO_LANGUAGES } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { byTestId, mountSettingsApp, openSettings, resetDocument, settle, typeInto } from './helpers';

// WP 5.22 §3.3: the interface language in Settings → General. Tests are a dev build, so the pseudo-languages show.

const CONTROL = 'settings.setting.general.language.control';

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
});

const options = (): string[] =>
  [...(byTestId(CONTROL) as HTMLSelectElement).options].map((option) => option.dataset['testid'] ?? '');

describe('the language setting', () => {
  it('lists System first, naming what the system resolves to, then English and the pseudo-languages', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'general');
    const rows = [...document.querySelectorAll<HTMLElement>('[data-setting-key]')];
    expect(rows[0]?.dataset['settingKey']).toBe('general.language');
    expect(options()).toEqual(
      ['system', 'en', ...PSEUDO_LANGUAGES].map((tag) => `settings.language.option.${tag}`),
    );
    const select = byTestId(CONTROL) as HTMLSelectElement;
    expect(select.value).toBe('system');
    expect(byTestId('settings.language.option.system')?.textContent).toBe('System (English)');
    expect(byTestId('settings.language.option.en')?.textContent).toBe('English');
    expect(byTestId('settings.language.option.en-XA')?.textContent).toBe('Pseudo: accented and longer');
    expect(byTestId('settings.language.option.ar-XB')?.textContent).toBe('Pseudo: right to left');
    expect(byTestId('settings.language.notOffered')).toBeNull();
  });

  it('picking a language stores it and switches the window without a reload', async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'general');
    await typeInto(byTestId(CONTROL), 'ar-XB');
    await settle(20);
    expect(app.shell.settings.settings['general.language']).toBe('ar-XB');
    expect(document.documentElement.lang).toBe('ar-XB');
    expect(document.documentElement.dir).toBe('rtl');
    await typeInto(byTestId(CONTROL), 'system');
    await settle(20);
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
  });

  it("a stored language the build doesn't offer shows System with a note, and stays stored", async () => {
    app = await mountSettingsApp();
    await app.shell.settings.set('general.language', 'zz');
    await openSettings(app, 'general');
    expect((byTestId(CONTROL) as HTMLSelectElement).value).toBe('system');
    expect(byTestId('settings.language.notOffered')?.textContent).toContain(
      'zz isn’t available in this version, so the system language is used',
    );
    expect(app.shell.settings.settings['general.language']).toBe('zz');
    expect(document.documentElement.lang).toBe('en');
  });
});
