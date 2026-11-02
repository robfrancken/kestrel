import { expect, type Page } from '@playwright/test';

// WP 5.22 §3.7: the pseudo-language scans reach each screen in English (their steps type English command titles),
// then show the pseudo-language over it.

/** The settings store's module, as the dev server serves it to the app: importing it again gives the same instance. */
const SETTINGS_STORE = '/src/shell/stores/settings.ts';

interface SettingsStoreModule {
  useSettingsStore(): { set(key: 'general.language', value: string): Promise<void> };
}

/**
 * Sets `general.language` to `tag` the way Settings does, through the app's own settings store, without touching the
 * UI, so open menus and dialogs stay open. The pseudo-languages are never picked from the system's languages.
 */
export async function showLanguage(page: Page, tag: string): Promise<void> {
  await page.evaluate(
    async ({ store, language }) => {
      const settings = (await import(/* @vite-ignore */ store)) as SettingsStoreModule;
      await settings.useSettingsStore().set('general.language', language);
    },
    { store: SETTINGS_STORE, language: tag },
  );
  await expect(page.locator('html')).toHaveAttribute('lang', tag);
}
