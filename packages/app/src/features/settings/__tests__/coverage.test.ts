import { SETTING_KEYS, type SettingKey } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { mountTestApp, type TestApp } from '../../../shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '../../../shell/registry';
import { byTestId, openSettings, resetDocument, settle, waitFor } from './helpers';

// WP 2.7 acceptance criterion 1: every key in the settings schema (02 §11) is editable from some section. The app
// runs with the features that exist (discovery), so sections from WP 2.5 and 2.6 count as soon as they merge.

/** Keys whose section belongs to a work package that hasn't merged yet. */
const ALLOWED_GAPS: Partial<Record<SettingKey, string>> = {
  'safety.defaultLevels': 'WP 2.6 (Safety section)',
  'safety.typedConfirmationForProduction': 'WP 2.6 (Safety section)',
  'transfer.toolPaths': 'WP 2.5 (Transfer tool paths)',
};

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

describe('settings coverage', () => {
  it('renders a control for every setting key, except the allowed gaps', async () => {
    app = await mountTestApp({ features: discoverFeatures(), catalogs: discoverFeatureLocales() });
    await openSettings(app);
    const rendered = new Set<string>();
    for (const section of app.shell.registry.settingsSections) {
      byTestId(`settings.sections.${section.id}`)?.click();
      await waitFor(`settings.section.${section.id}`);
      // Custom sections load lazily: give each up to a second to render the keys it declares.
      const started = Date.now();
      while (
        Date.now() - started < 1000 &&
        !(section.keys ?? []).every((key) => document.querySelector(`[data-setting-key="${key}"]`))
      )
        await settle(10);
      for (const el of document.querySelectorAll<HTMLElement>('[data-setting-key]'))
        rendered.add(el.dataset['settingKey'] ?? '');
    }
    const missing = SETTING_KEYS.filter((key) => !rendered.has(key) && !(key in ALLOWED_GAPS));
    expect(missing).toEqual([]);
    // Every rendered key is a real one: a typo in a section's keys shows up here.
    expect([...rendered].filter((key) => !(SETTING_KEYS as string[]).includes(key))).toEqual([]);
  });
});
