import { withBrand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import en from '../src/main/locales/en.json';
import { createStrings, t } from '../src/main/strings';

// WP 5.22 §3.4, §3.8: the main process's own text in the interface language, English for each key a translation
// lacks, and values inserted in one pass, as they are.

const german = {
  'fatal.restart': 'Neu starten',
  'update.ready.title': '{brand} neu starten',
  'preConnect.message': 'Diesen Befehl vor dem Verbinden mit {connection} ({destination}) ausführen?',
  'cli.install': '',
};

describe('main strings', () => {
  it('t reads the set language and falls back to English per key', () => {
    const strings = createStrings(new Map([['de', german]]));
    expect(strings.t('fatal.restart')).toBe(en['fatal.restart']);
    strings.setLanguage('de');
    expect(strings.t('fatal.restart')).toBe('Neu starten');
    expect(strings.t('fatal.copyDiagnostics')).toBe(en['fatal.copyDiagnostics']);
    // An empty translation is no translation.
    expect(strings.t('cli.install')).toBe(en['cli.install']);
    // A language without a file is English throughout.
    strings.setLanguage('fr');
    expect(strings.t('fatal.restart')).toBe(en['fatal.restart']);
  });

  it('language() is the language set last, English at first', () => {
    const strings = createStrings(new Map([['de', german]]));
    expect(strings.language()).toBe('en');
    strings.setLanguage('de');
    expect(strings.language()).toBe('de');
  });

  it('brand placeholders are filled in translations', () => {
    const strings = createStrings(new Map([['de', german]]));
    strings.setLanguage('de');
    expect(strings.t('update.ready.title')).toBe(withBrand('{brand} neu starten'));
  });

  it('a value that looks like a placeholder is inserted verbatim: {destination}', () => {
    const strings = createStrings(new Map([['de', german]]));
    strings.setLanguage('de');
    expect(
      strings.t('preConnect.message', { connection: '{destination}', destination: 'db.example:5432' }),
    ).toBe('Diesen Befehl vor dem Verbinden mit {destination} (db.example:5432) ausführen?');
    // The module's own t, in English: the same one pass, and a value naming {brand} stays as it is.
    expect(t('preConnect.title', { connection: '{brand} {constructor}' })).toBe(
      withBrand(en['preConnect.title']).replace('{connection}', '{brand} {constructor}'),
    );
  });

  it('a placeholder without a value stays as written, and never reads Object.prototype', () => {
    const strings = createStrings(new Map([['de', { 'fatal.restart': 'Neu {constructor} {toString}' }]]));
    strings.setLanguage('de');
    expect(strings.t('fatal.restart')).toBe('Neu {constructor} {toString}');
  });

  it('a release offers the shipped languages with a file; a dev build every file', () => {
    const strings = createStrings(
      new Map([
        ['pl', {}],
        ['de', {}],
      ]),
    );
    expect(strings.languages(false)).toEqual(['en']);
    expect(strings.languages(true)).toEqual(['en', 'de', 'pl']);
  });
});
