import { defaultSettings, SETTING_KEYS, type SettingKey } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { mountTestApp, type TestApp } from '#app/shell/__tests__/harness';
import { discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';
import { byTestId, openFolds, openSettings, resetDocument, settle, waitFor } from './helpers';

// WP 2.7 acceptance criterion 1: every key in the settings schema (02 §11) is editable from some section. The app
// runs with the features that exist (discovery), so sections from WP 2.5 and 2.6 count as soon as they merge.

/** Keys no section edits yet, each with the work package that will add it. */
const ALLOWED_GAPS: Partial<Record<SettingKey, string>> = {
  'labs.projects': 'on by default since C1b and still listed in no section: no toggle for the Projects UI',
  'protection.confirmTags':
    'retired by 11.3 (suite principles F3), migrated into safety.ladder; kept so old settings files load',
  'monitor.focusedSeconds':
    'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.backgroundMinutes':
    'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.concurrency':
    'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.maxSessions':
    'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.logs.retentionDays':
    'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.logs.maxMiB':
    'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.logs.accessLines':
    'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.notifications.perServerPerHour':
    'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.rules': 'the monitor applet’s Settings page arrives with WP 16.7 (monitor applet design §5.4)',
  'monitor.vulnerabilityData':
    'the monitor applet’s Phase 2 settings arrive with WP 16.15 (monitor applet design §5.4)',
  'monitor.endOfLifeData':
    'the monitor applet’s Phase 2 settings arrive with WP 16.15 (monitor applet design §5.4)',
  'monitor.vulns.source':
    'the monitor applet’s Phase 2 settings arrive with WP 16.15 (monitor applet design §5.4)',
  'monitor.vulns.osFixableOnly':
    'the monitor applet’s Phase 2 settings arrive with WP 16.15 (monitor applet design §5.4)',
  'monitor.vulns.alertDev':
    'the monitor applet’s Phase 2 settings arrive with WP 16.15 (monitor applet design §5.4)',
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
  // Mounts the whole app and visits every section: about 20 s alone on a loaded machine (2026-11-14), so about three
  // times that.
  it('renders a control for every setting key, except the allowed gaps', { timeout: 60_000 }, async () => {
    app = await mountTestApp({ features: discoverFeatures(), catalogs: discoverFeatureLocales() });
    await openSettings(app);
    const rendered = new Set<string>();
    // A section whose setting is off isn't listed (Servers, with labs.projects off; it edits no setting keys).
    const listed = app.shell.registry.settingsSections.filter(
      (s) => s.when?.(app?.shell.settings.settings ?? defaultSettings()) ?? true,
    );
    for (const section of listed) {
      await app.shell.commands.execute('settings.open', { section: section.id });
      await waitFor(`settings.section.${section.id}`, WAIT_MS);
      // Custom sections load lazily: give each time to render the keys it declares, folded ones included.
      const started = Date.now();
      while (
        Date.now() - started < WAIT_MS &&
        !(section.keys ?? []).every((key) => document.querySelector(`[data-setting-key="${key}"]`))
      )
        await openFolds();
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
