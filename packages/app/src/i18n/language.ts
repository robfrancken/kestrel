import { isRtlLanguage, resolveLanguage, type Settings } from '@suite/contracts';
import { computed, shallowRef, watch, type Ref } from 'vue';

import type { LanguageSwitcher } from './switcher';

// The interface language from settings (WP 5.22 §3.2): `general.language`, or the OS's preferred languages while it
// is 'system', resolved by the same contract helper the main process uses. html gets the shown language's lang and dir.

/** The reading direction of a language: `dir` on html, and the reka-ui parts' direction (App.vue). */
export const directionOf = (tag: string): 'ltr' | 'rtl' => (isRtlLanguage(tag) ? 'rtl' : 'ltr');

export interface ApplyLanguageDeps {
  switcher: LanguageSwitcher;
  /** The languages this build offers (availableLanguages). */
  available: readonly string[];
  /** The OS's preferred languages, most wanted first: `navigator.languages`. */
  preferred(): readonly string[];
  root?: HTMLElement;
}

export function applyLanguage(settings: Readonly<Ref<Settings>>, deps: ApplyLanguageDeps): () => void {
  const root = deps.root ?? document.documentElement;
  // Bumped on `languagechange`, so the system's languages are read again.
  const system = shallowRef(0);
  const onLanguageChange = (): void => {
    system.value++;
  };
  window.addEventListener('languagechange', onLanguageChange);
  const wanted = computed(() => {
    void system.value;
    return resolveLanguage(settings.value['general.language'], deps.preferred(), deps.available);
  });
  const stop = watch(
    wanted,
    async (tag) => {
      const shown = await deps.switcher.switchTo(tag);
      if (shown === null) return;
      root.lang = shown;
      root.dir = directionOf(shown);
    },
    { immediate: true },
  );
  return () => {
    stop();
    window.removeEventListener('languagechange', onLanguageChange);
  };
}
