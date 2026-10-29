import { withBrand } from '@suite/brand';
import { createI18n } from 'vue-i18n';

import shell from '../shell/locales/en.json';
import { availableLanguages } from './catalogs';
import { pluralRule } from './plural';

// vue-i18n (spec 03 §11): shell strings plus every applet's and feature's catalog, discovered, merged, in English, the
// source and the fallback per key. Other languages load when chosen (WP 5.22, switcher.ts). `{brand}` in any string
// becomes the product name from @suite/brand (spec 03 §8).

export type Catalog = Record<string, unknown>;

export function mergeCatalogs(target: Catalog, source: Catalog): Catalog {
  for (const [key, value] of Object.entries(source)) {
    const existing = target[key];
    target[key] =
      value !== null && typeof value === 'object' && existing !== null && typeof existing === 'object'
        ? mergeCatalogs({ ...(existing as Catalog) }, value as Catalog)
        : value;
  }
  return target;
}

/** Fills `{brand}` in every string of a catalog. */
export function fillCatalog(catalog: Catalog, fill: (text: string) => string): Catalog {
  return Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [
      key,
      typeof value === 'string'
        ? fill(value)
        : value !== null && typeof value === 'object'
          ? fillCatalog(value as Catalog, fill)
          : value,
    ]),
  );
}

export function createShellI18n(
  featureCatalogs: Catalog[] = [],
  fill: (text: string) => string = withBrand,
  /** The languages that may be shown, for their plural rules. */
  languages: readonly string[] = availableLanguages(import.meta.env.DEV),
) {
  const merged = featureCatalogs.reduce(
    (all, catalog) => mergeCatalogs(all, catalog),
    mergeCatalogs({}, shell as Catalog),
  );
  // Keyed by any language, not just 'en': the others arrive when chosen.
  const messages: Record<string, Record<string, string>> = {
    en: fillCatalog(merged, fill) as unknown as Record<string, string>,
  };
  return createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    messages,
    pluralRules: Object.fromEntries(['en', ...languages].map((tag) => [tag, pluralRule(tag)])),
    missingWarn: false,
    fallbackWarn: false,
  });
}

export type ShellI18n = ReturnType<typeof createShellI18n>;
