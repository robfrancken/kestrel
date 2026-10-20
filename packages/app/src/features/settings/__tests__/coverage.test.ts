import { defaultSettings, SETTING_KEYS, type SettingKey } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { mountTestApp, type TestApp } from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { byTestId, openSettings, resetDocument, settle, waitFor } from './helpers';

// WP 2.7 acceptance criterion 1: every key in the settings schema (02 §11) is editable from some section. The app
// runs with the features that exist (discovery), so sections from WP 2.5 and 2.6 count as soon as they merge.

/** Keys no section edits yet, each with the work package that will add it. */
const ALLOWED_GAPS: Partial<Record<SettingKey, string>> = {
  'labs.projects': 'on by default since C1b and still listed in no section: no toggle for the Projects UI',
  'protection.confirmTags':
    'retired by 11.3 (suite principles F3), migrated into safety.ladder; kept so old settings files load',
  'explain.layout': 'UI arrives with WP 5.9 (frozen by WP 4.1)',
  'explain.widthBy': 'UI arrives with WP 5.9 (frozen by WP 4.1)',
  'explain.estimateMissFactor': 'UI arrives with WP 5.9 (frozen by WP 4.1)',
  'sites.basePort': 'UI arrives with WP 13.5 (frozen by WP 13.1)',
  'sites.stopOnQuit': 'UI arrives with WP 13.5 (frozen by WP 13.1)',
  'sites.autoRestart': 'UI arrives with WP 13.5 (frozen by WP 13.1)',
  'query.parameterStyles': 'UI arrives with WP 5.13 (frozen by WP 4.1)',
  'connections.ssmPluginPath': 'UI arrives with WP 5.19 (frozen by WP 4.1)',
  'general.language': 'UI arrives with WP 5.22 (frozen by WP 4.1)',
  'review.refreshMinutes': 'UI arrives with WP 14.6 (frozen by WP 14.1)',
  'deploy.historyLimit': 'UI arrives with WP 15.5 (frozen by WP 15.1)',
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
  // Mounts the whole app and visits every section: seconds on a loaded machine, so more than the default 5 s.
  it('renders a control for every setting key, except the allowed gaps', { timeout: 20_000 }, async () => {
    app = await mountTestApp({ features: discoverFeatures(), catalogs: discoverFeatureLocales() });
    await openSettings(app);
    const rendered = new Set<string>();
    // A section whose setting is off isn't listed (Servers, with labs.projects off; it edits no setting keys).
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
