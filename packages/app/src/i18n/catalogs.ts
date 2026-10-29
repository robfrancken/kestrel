import { PSEUDO_LANGUAGES, SHIPPED_LANGUAGES } from '@suite/contracts';

import type { Catalog } from '.';

// Translations (WP 5.22 §3.2): every `locales/<lang>.json` beside an `en.json`, found at build time and loaded only
// when its language is chosen. English stays eager (shell/registry.ts). Loaders are keyed by the file names the build
// found, so no path is ever built from the setting: a tag without files has no loader.

export type Loader = () => Promise<Catalog>;

const discovered = import.meta.glob<Catalog>(
  [
    '../shell/locales/*.json',
    '../features/*/locales/*.json',
    '../applets/*/locales/*.json',
    '../applets/*/features/*/locales/*.json',
    '!**/en.json',
  ],
  { import: 'default' },
);

const SHELL = '../shell/';
const PSEUDO = new Set<string>(PSEUDO_LANGUAGES);

/** en-XA and ar-XB: generated from English in dev and test builds (WP 5.22 §3.7), never files. */
export const isPseudoLanguage = (tag: string): boolean => PSEUDO.has(tag);

/** A name Intl accepts as a language tag: `de_DE.json` would make Intl.PluralRules throw at startup. */
function isLanguageTag(name: string): boolean {
  try {
    Intl.getCanonicalLocales(name);
    return true;
  } catch {
    return false;
  }
}

/** Each language's loaders, by file name without `.json`: the shell's file first, then the rest in path order. */
export function languageLoaders(modules: Record<string, Loader> = discovered): Map<string, Loader[]> {
  const paths = Object.keys(modules).sort(
    (a, b) => Number(b.startsWith(SHELL)) - Number(a.startsWith(SHELL)) || a.localeCompare(b),
  );
  const loaders = new Map<string, Loader[]>();
  for (const path of paths) {
    const tag = /([^/]+)\.json$/.exec(path)?.[1];
    const load = modules[path];
    if (tag === undefined || tag === 'en' || load === undefined || !isLanguageTag(tag)) continue;
    loaders.set(tag, [...(loaders.get(tag) ?? []), load]);
  }
  return loaders;
}

/**
 * The languages a build offers, English first. A release: the shipped ones that have files. A dev or test build:
 * every one with files, so translators can try theirs before it ships, then the pseudo-languages.
 */
export function availableLanguages(
  dev: boolean,
  loaders: ReadonlyMap<string, readonly Loader[]> = languageLoaders(),
): string[] {
  if (!dev) return SHIPPED_LANGUAGES.filter((tag) => tag === 'en' || loaders.has(tag));
  const withFiles = [...loaders.keys()].filter((tag) => !isPseudoLanguage(tag)).sort();
  return ['en', ...withFiles, ...PSEUDO_LANGUAGES];
}
