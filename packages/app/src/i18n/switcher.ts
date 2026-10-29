import { fillCatalog, mergeCatalogs, type Catalog, type ShellI18n } from '.';
import type { Loader } from './catalogs';
import { usableMessages } from './validate';

// Switching the interface language (WP 5.22 §3.2): loads a language's files once, keeps only the messages that can be
// shown, then shows it. vue-i18n falls back to English per key. The last choice wins; a failed load shows English.

export interface LanguageSwitcher {
  /** Shows `tag`. Resolves to the language now shown ('en' when its files failed to load), or null when a later call superseded this one. */
  switchTo(tag: string): Promise<string | null>;
}

export interface LanguageSwitcherDeps {
  loaders: ReadonlyMap<string, readonly Loader[]>;
  /** Fills `{brand}` and `{applet.<id>…}` (withBrand). */
  fill: (text: string) => string;
  /** English's messages, filled: the keys a translation may have. */
  english: Catalog;
}

export function createLanguageSwitcher(i18n: ShellI18n, deps: LanguageSwitcherDeps): LanguageSwitcher {
  const loads = new Map<string, Promise<void>>([['en', Promise.resolve()]]);
  let latest = 0;

  const load = (tag: string): Promise<void> => {
    const cached = loads.get(tag);
    if (cached) return cached;
    const loading = Promise.all((deps.loaders.get(tag) ?? []).map((loader) => loader())).then((parts) => {
      const merged = parts.reduce<Catalog>((all, part) => mergeCatalogs(all, part), {});
      i18n.global.setLocaleMessage(
        tag,
        usableMessages(fillCatalog(merged, deps.fill), deps.english, tag) as Record<string, string>,
      );
    });
    loads.set(tag, loading);
    // A failed load may succeed on a later switch to the language (a chunk that didn't arrive), so it isn't kept.
    loading.catch(() => loads.delete(tag));
    return loading;
  };

  return {
    async switchTo(tag) {
      const turn = ++latest;
      let shown = tag;
      try {
        await load(tag);
      } catch {
        // Shipped code doesn't log to the console (04 §7): what the user sees is English, not a half-switched window.
        shown = 'en';
      }
      if (turn !== latest) return null;
      i18n.global.locale.value = shown;
      return shown;
    },
  };
}
