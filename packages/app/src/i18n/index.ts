import { withBrand } from '@suite/brand';
import { createI18n } from 'vue-i18n';

import shell from '../shell/locales/en.json';

// vue-i18n (spec 03 §11): English only in v1. Shell strings plus every applet's and feature's catalog, discovered,
// merged. `{brand}` in any string becomes the product name from @suite/brand (spec 03 §8).

type Catalog = Record<string, unknown>;

function merge(target: Catalog, source: Catalog): Catalog {
  for (const [key, value] of Object.entries(source)) {
    const existing = target[key];
    target[key] =
      value !== null && typeof value === 'object' && existing !== null && typeof existing === 'object'
        ? merge({ ...(existing as Catalog) }, value as Catalog)
        : value;
  }
  return target;
}

/** Fills `{brand}` in every string of a catalog. */
function branded(catalog: Catalog, fill: (text: string) => string): Catalog {
  return Object.fromEntries(
    Object.entries(catalog).map(([key, value]) => [
      key,
      typeof value === 'string'
        ? fill(value)
        : value !== null && typeof value === 'object'
          ? branded(value as Catalog, fill)
          : value,
    ]),
  );
}

export function createShellI18n(featureCatalogs: Catalog[] = [], fill: (text: string) => string = withBrand) {
  const merged = featureCatalogs.reduce((all, catalog) => merge(all, catalog), merge({}, shell as Catalog));
  const messages = branded(merged, fill);
  return createI18n({
    legacy: false,
    locale: 'en',
    fallbackLocale: 'en',
    messages: { en: messages as unknown as Record<string, string> },
    missingWarn: false,
    fallbackWarn: false,
  });
}

export type ShellI18n = ReturnType<typeof createShellI18n>;
