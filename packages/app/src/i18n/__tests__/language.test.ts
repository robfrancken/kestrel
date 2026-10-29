import { defaultSettings, type Settings } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextTick, shallowRef } from 'vue';

import { createShellI18n } from '..';
import { availableLanguages, type Loader } from '../catalogs';
import { applyLanguage } from '../language';
import { createLanguageSwitcher } from '../switcher';

// WP 5.22 §3.2: the language service. A switch shows the language at once, English for what it lacks, and the last
// choice wins; html carries lang and dir.

const english = { test: { greeting: 'Hello', save: 'Save', tables: '{count} table | {count} tables' } };
const german = { test: { greeting: 'Hallo', tables: '{count} Tabelle | {count} Tabellen' } };
const polish = {
  test: { greeting: 'Cześć', tables: '{count} tabela | {count} tabele | {count} tabel | {count} tabeli' },
};
const arabic = { test: { greeting: 'مرحبا' } };

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const now =
  (catalog: Record<string, unknown>): Loader =>
  () =>
    Promise.resolve(catalog);

function setup(
  loaders: Map<string, Loader[]> = new Map([
    ['de', [now(german)]],
    ['pl', [now(polish)]],
    ['ar', [now(arabic)]],
  ]),
) {
  const i18n = createShellI18n([english], (text) => text, ['en', ...loaders.keys()]);
  const switcher = createLanguageSwitcher(i18n, {
    loaders,
    fill: (text) => text,
    english: i18n.global.getLocaleMessage('en'),
  });
  const t = (key: string, params: Record<string, unknown> = {}) => i18n.global.t(key, params);
  return { i18n, switcher, t };
}

const settingsWith = (language: string) =>
  shallowRef<Settings>({ ...defaultSettings(), 'general.language': language });

/** Lets the watcher run and the loads settle. */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await nextTick();
    await Promise.resolve();
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
});

describe('createLanguageSwitcher', () => {
  it('switching to de shows German at once and English for keys de lacks', async () => {
    const { i18n, switcher, t } = setup();
    expect(await switcher.switchTo('de')).toBe('de');
    expect(i18n.global.locale.value).toBe('de');
    expect(t('test.greeting')).toBe('Hallo');
    expect(t('test.save')).toBe('Save');
    expect(t('test.tables', { count: 2 })).toBe('2 Tabellen');
  });

  it("plurals follow the shown language's forms", async () => {
    const { switcher, t } = setup();
    await switcher.switchTo('pl');
    expect([1, 2, 5, 22, 1.5].map((count) => t('test.tables', { count }))).toEqual([
      '1 tabela',
      '2 tabele',
      '5 tabel',
      '22 tabele',
      '1.5 tabeli',
    ]);
  });

  it('te() finds a key English has while the language lacks it, so te-guarded labels never show a key path', async () => {
    const { i18n, switcher } = setup();
    await switcher.switchTo('de');
    expect(i18n.global.te('test.save')).toBe(true);
    expect(i18n.global.te('test.greeting')).toBe(true);
    expect(i18n.global.te('test.nowhere')).toBe(false);
    // Asking for one language still asks only that one.
    expect(i18n.global.te('test.save', 'de')).toBe(false);
  });

  it('two quick switches: the last choice wins even when the first load finishes later', async () => {
    const slow = deferred<Record<string, unknown>>();
    const { i18n, switcher, t } = setup(
      new Map([
        ['de', [() => slow.promise]],
        ['pl', [now(polish)]],
      ]),
    );
    const first = switcher.switchTo('de');
    const second = switcher.switchTo('pl');
    expect(await second).toBe('pl');
    slow.resolve(german);
    expect(await first).toBeNull();
    expect(i18n.global.locale.value).toBe('pl');
    expect(t('test.greeting')).toBe('Cześć');
  });

  it('a language whose files fail to load leaves English', async () => {
    const { i18n, switcher, t } = setup(
      new Map([
        ['de', [now(german)]],
        ['pl', [now(polish), () => Promise.reject(new Error('missing chunk'))]],
      ]),
    );
    await switcher.switchTo('de');
    expect(await switcher.switchTo('pl')).toBe('en');
    expect(i18n.global.locale.value).toBe('en');
    expect(t('test.greeting')).toBe('Hello');
  });

  it('a language loads once per session; switching back is instant', async () => {
    const load = vi.fn(now(german));
    const { switcher, t } = setup(new Map([['de', [load]]]));
    await switcher.switchTo('de');
    await switcher.switchTo('en');
    expect(t('test.greeting')).toBe('Hello');
    await switcher.switchTo('de');
    expect(t('test.greeting')).toBe('Hallo');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a tag without files shows English under that tag', async () => {
    const { i18n, switcher, t } = setup();
    expect(await switcher.switchTo('en-XA')).toBe('en-XA');
    expect(i18n.global.locale.value).toBe('en-XA');
    expect(t('test.greeting')).toBe('Hello');
  });
});

describe('applyLanguage', () => {
  it('a set language is shown, and html gets lang and dir', async () => {
    const { switcher, t } = setup();
    const settings = settingsWith('ar');
    const root = document.documentElement;
    const stop = applyLanguage(settings, {
      switcher,
      available: ['en', 'de', 'ar'],
      preferred: () => ['de-DE'],
      root,
    });
    await flush();
    expect(t('test.greeting')).toBe('مرحبا');
    expect(root.lang).toBe('ar');
    expect(root.dir).toBe('rtl');
    settings.value = { ...settings.value, 'general.language': 'de' };
    await flush();
    expect(t('test.greeting')).toBe('Hallo');
    expect(root.lang).toBe('de');
    expect(root.dir).toBe('ltr');
    stop();
  });

  it('system follows navigator.languages through resolveLanguage, and languagechange', async () => {
    const { switcher, t } = setup();
    let preferred = ['fr-CA', 'pl-PL'];
    const stop = applyLanguage(settingsWith('system'), {
      switcher,
      available: ['en', 'de', 'pl'],
      preferred: () => preferred,
    });
    await flush();
    expect(t('test.greeting')).toBe('Cześć');
    preferred = ['de-AT'];
    window.dispatchEvent(new Event('languagechange'));
    await flush();
    expect(t('test.greeting')).toBe('Hallo');
    expect(document.documentElement.lang).toBe('de');
    stop();
    // Stopped: a later change does nothing.
    preferred = ['pl'];
    window.dispatchEvent(new Event('languagechange'));
    await flush();
    expect(t('test.greeting')).toBe('Hallo');
  });

  it('a failed load leaves html in English too', async () => {
    const { switcher } = setup(new Map([['de', [() => Promise.reject(new Error('gone'))]]]));
    const stop = applyLanguage(settingsWith('de'), {
      switcher,
      available: ['en', 'de'],
      preferred: () => [],
    });
    await flush();
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
    stop();
  });

  it('an unshipped setting in a release resolves to the system language', async () => {
    // A release offers only shipped languages that have files: de has files but isn't shipped.
    const loaders = new Map([
      ['de', [now(german)]],
      ['pl', [now(polish)]],
    ]);
    expect(availableLanguages(false, loaders)).toEqual(['en']);
    const { switcher, t } = setup(loaders);
    // As if pl shipped: a stored de (an import, or a dev build's choice) gives way to the system's pl.
    const stop = applyLanguage(settingsWith('de'), {
      switcher,
      available: ['en', 'pl'],
      preferred: () => ['pl-PL'],
    });
    await flush();
    expect(t('test.greeting')).toBe('Cześć');
    stop();
  });
});
