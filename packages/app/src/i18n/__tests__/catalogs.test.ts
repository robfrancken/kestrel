import { PSEUDO_LANGUAGES, SHIPPED_LANGUAGES } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import { availableLanguages, languageLoaders, withPseudoLanguages, type Loader } from '../catalogs';
import { pseudoText } from '../pseudo';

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

describe('withPseudoLanguages', () => {
  const english = { save: 'Save {name}', nested: { tables: '{count} table | {count} tables' } };

  it('the pseudo-languages a build offers load English made pseudo, before brand placeholders are filled', async () => {
    const loaders = withPseudoLanguages(
      new Map([['de', [load]]]),
      ['en', 'de', ...PSEUDO_LANGUAGES],
      () => english,
    );
    expect([...loaders.keys()]).toEqual(['de', ...PSEUDO_LANGUAGES]);
    const [accented] = loaders.get('en-XA') ?? [];
    expect(await accented?.()).toEqual({
      save: pseudoText('Save {name}', 'accented'),
      nested: { tables: pseudoText('{count} table | {count} tables', 'accented') },
    });
    const [rtl] = loaders.get('ar-XB') ?? [];
    expect(await rtl?.()).toMatchObject({ save: pseudoText('Save {name}', 'rtl') });
  });

  it('a release, which offers no pseudo-language, gets no pseudo loader and never reads English', () => {
    const read = vi.fn(() => english);
    const loaders = withPseudoLanguages(new Map([['de', [load]]]), ['en', 'de'], read);
    expect([...loaders.keys()]).toEqual(['de']);
    expect(read).not.toHaveBeenCalled();
  });
});
