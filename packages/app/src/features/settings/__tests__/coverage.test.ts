import { defaultSettings, SETTING_KEYS, type SettingKey } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { mountTestApp, type TestApp } from '../../../shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '../../../shell/registry';
import { byTestId, openSettings, resetDocument, settle, waitFor } from './helpers';

// WP 2.7 acceptance criterion 1: every key in the settings schema (02 §11) is editable from some section. The app
// runs with the features that exist (discovery), so sections from WP 2.5 and 2.6 count as soon as they merge.

/** Keys no section edits yet, each with the work package that will add it. */
const ALLOWED_GAPS: Partial<Record<SettingKey, string>> = {
  'labs.projects': 'hidden until the code applet ships (C1b turns it on by default)',
  'code.timeoutSeconds': '8.4 (run-code C4) adds the code section',
  'code.phpBinary': '8.4 (run-code C4) adds the code section',
  'protection.confirmTags':
    'retired by 11.3 (suite principles F3), migrated into safety.ladder; kept so old settings files load',
  'timeline.retention': '11.4 (suite principles F4)',
  'notifications.os': '11.4 (suite principles F4)',
  'shell.editorCommand': '11.4 (suite principles F4)',
  'appearance.shape': '12.2 (design language D2) adds the shape and reduced-motion controls',
  'appearance.reducedMotion': '12.2 (design language D2) adds the shape and reduced-motion controls',
  'editor.keyBindings': '10.3 (vim) adds it to the Editor section',
};

// Each section loads lazily: in a busy full run that takes longer than the harness's 2 s wait. (The helpers set the
// test timeout.)
const WAIT_MS = 10_000;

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
    // A section behind a hidden setting isn't listed (Servers, behind labs.projects; it edits no setting keys).
    const listed = app.shell.registry.settingsSections.filter(
      (s) => s.when?.(app?.shell.settings.settings ?? defaultSettings()) ?? true,
    );
    for (const section of listed) {
      byTestId(`settings.sections.${section.id}`)?.click();
      await waitFor(`settings.section.${section.id}`, WAIT_MS);
      // Custom sections load lazily: give each time to render the keys it declares.
      const started = Date.now();
      while (
        Date.now() - started < WAIT_MS &&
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

  it('finds the Safety settings by searching (APP-8)', async () => {
    app = await mountTestApp({ features: discoverFeatures(), catalogs: discoverFeatureLocales() });
    await openSettings(app);
    const search = byTestId('settings.search') as HTMLInputElement;
    for (const query of ['typed confirmation', 'default levels']) {
      search.value = query;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
      expect(byTestId('settings.section.safety'), query).not.toBeNull();
    }
  });
});
