import type { PreloadApi } from '@suite/contracts';
import type { StorageLike } from '@suite/mock-core';

import { fixtureCatalog, fixtureFeature } from '../../../shell/__tests__/fixtures/everything';
import { byTestId, mountTestApp, settle, waitFor, type TestApp } from '../../../shell/__tests__/harness';
import type { FeatureDefinition } from '../../../shell/types';
import settingsFeature from '../feature';
import settingsCatalog from '../locales/en.json';

// Mounts the real shell on the mock core with the settings feature (and the shell's fixture feature, whose
// `fixture.settings` section shows that other features' sections are listed).

export { byTestId, settle, waitFor };

export async function mountSettingsApp(
  options: {
    features?: FeatureDefinition[];
    catalogs?: Record<string, unknown>[];
    storage?: StorageLike;
    preload?: PreloadApi | null;
  } = {},
): Promise<TestApp> {
  return mountTestApp({
    features: [settingsFeature, fixtureFeature, ...(options.features ?? [])],
    catalogs: [settingsCatalog, fixtureCatalog, ...(options.catalogs ?? [])],
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.preload !== undefined ? { preload: options.preload } : {}),
  });
}

/** Opens the settings view through its command and waits for it. */
export async function openSettings(app: TestApp, section?: string): Promise<HTMLElement> {
  await app.shell.commands.execute('settings.open', section === undefined ? {} : { section });
  return waitFor('settings.view');
}

export const key = (k: string, extra: Partial<KeyboardEventInit> & { code?: string } = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
};

/** Sets an input's or select's value and fires the events Vue listens to. */
export async function typeInto(el: HTMLElement | null, value: string, commit = true): Promise<void> {
  if (!(
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  ))
    throw new Error('not an input');
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  if (commit) el.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

export function resetDocument(): void {
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-density');
}
