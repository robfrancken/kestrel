import { PSEUDO_LANGUAGES, SHIPPED_LANGUAGES } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { availableLanguages, languageLoaders, type Loader } from '../catalogs';

// WP 5.22 §3.2: translations are found at build time, keyed by file name; which languages a build offers.

const load: Loader = () => Promise.resolve({});

describe('languageLoaders', () => {
  it('groups the files of each language by file name, the shell first, never English', () => {
    const loaders = languageLoaders({
      '../features/settings/locales/de.json': load,
      '../shell/locales/de.json': load,
      '../applets/database/locales/pt-BR.json': load,
      '../features/settings/locales/en.json': load,
    });
    expect([...loaders.keys()].sort()).toEqual(['de', 'pt-BR']);
    expect(loaders.get('de')).toHaveLength(2);
    expect(loaders.get('pt-BR')).toHaveLength(1);
  });

  it('skips a file whose name is not a language tag, so it never reaches Intl', () => {
    const loaders = languageLoaders({ '../shell/locales/de_DE.json': load, '../shell/locales/x.json': load });
    expect([...loaders.keys()]).toEqual([]);
  });

  it('finds no English file among the discovered ones', () => {
    expect(languageLoaders().has('en')).toBe(false);
  });
});

describe('availableLanguages', () => {
  const loaders = new Map([
    ['de', [load]],
    ['pl', [load]],
  ]);

  it('a release offers the shipped languages that have files, English always', () => {
    expect(availableLanguages(false, loaders)).toEqual(
      SHIPPED_LANGUAGES.filter((tag) => tag === 'en' || loaders.has(tag)),
    );
    expect(availableLanguages(false, new Map())).toEqual(['en']);
  });

  it('a dev or test build offers every language with files, then the pseudo-languages', () => {
    expect(availableLanguages(true, loaders)).toEqual(['en', 'de', 'pl', ...PSEUDO_LANGUAGES]);
  });

  it('a pseudo-language is never offered twice, even with a file of its name', () => {
    expect(availableLanguages(true, new Map([['en-XA', [load]]]))).toEqual(['en', ...PSEUDO_LANGUAGES]);
  });
});
