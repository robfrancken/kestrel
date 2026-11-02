/// <reference types="vite/client" />
import { withBrand } from '@suite/brand';
import { SHIPPED_LANGUAGES } from '@suite/contracts';

import en from './locales/en.json';

// User-facing text the main process shows itself: the fatal screen, the update, command-line tool and pre-connect
// dialogs, and its own menu labels. It follows the interface language (WP 5.22 §3.4): each `locales/<lang>.json`
// beside en.json, a few KiB of flat keys written by Weblate, is bundled. English shows for each key a language lacks.
// Native role items (Edit, Window, About, Quit) are labelled by the OS.

export type StringKey = keyof typeof en;
type Catalog = Readonly<Partial<Record<string, unknown>>>;

export interface Strings {
  t(key: StringKey, values?: Record<string, string | number>): string;
  /** The language `t` reads; one without a file shows English. */
  setLanguage(tag: string): void;
  /** The language set last ('en' until one is): the fatal screen's `lang` and `dir`. */
  language(): string;
  /** The languages there is text for: a release, the shipped ones with a file; a dev build, every file. English first. */
  languages(dev: boolean): string[];
}

export function createStrings(translations: ReadonlyMap<string, Catalog>): Strings {
  let language = 'en';
  return {
    t(key, values = {}) {
      const translated = translations.get(language)?.[key];
      const text = withBrand(
        typeof translated === 'string' && translated.trim() !== '' ? translated : en[key],
      );
      // One pass, so a value that looks like a placeholder ({destination}, {brand}) is inserted as it is.
      return text.replace(/\{(\w+)\}/g, (placeholder, name: string) =>
        Object.hasOwn(values, name) ? String(values[name]) : placeholder,
      );
    },
    setLanguage(tag) {
      language = tag;
    },
    language: () => language,
    languages(dev) {
      if (!dev) return SHIPPED_LANGUAGES.filter((tag) => tag === 'en' || translations.has(tag));
      return ['en', ...[...translations.keys()].sort()];
    },
  };
}

const bundled = import.meta.glob<Catalog>(['./locales/*.json', '!./locales/en.json'], {
  eager: true,
  import: 'default',
});
const strings = createStrings(
  new Map(
    Object.entries(bundled).map(([file, catalog]) => [/([^/]+)\.json$/.exec(file)?.[1] ?? file, catalog]),
  ),
);

export const t: Strings['t'] = (key, values) => strings.t(key, values);
export const setLanguage: Strings['setLanguage'] = (tag) => strings.setLanguage(tag);
export const language: Strings['language'] = () => strings.language();
/** The languages the main process has text for in this build (see Strings.languages). */
export const mainLanguages = (dev: boolean = import.meta.env.DEV): string[] => strings.languages(dev);
