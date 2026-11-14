import { afterEach, describe, expect, it } from 'vitest';

import type { TestApp } from '#app/shell/__tests__/harness';
import { discoverFeatureLocales } from '#app/shell/registry';
import { byTestId, mountSettingsApp, openSettings, resetDocument, settle, waitFor } from './helpers';

// Settings copy trim (UI design pass follow-up from #599): a setting row's help is one short sentence saying what the
// setting does for you. Edge cases, platform notes and examples go in `settings.setting.<key>.details`, which the row
// shows in its own "Details" fold.

/** Every `settings.setting.<key>.<field>` string in every feature's English catalog, by key. */
function settingTexts(field: 'description' | 'details'): Record<string, string> {
  const found: Record<string, string> = {};
  for (const catalog of discoverFeatureLocales()) {
    const settings =
      (catalog['settings'] as { setting?: Record<string, unknown> } | undefined)?.setting ?? {};
    const walk = (node: unknown, path: string[]): void => {
      if (typeof node !== 'object' || node === null) return;
      for (const [name, value] of Object.entries(node)) {
        if (name === field && typeof value === 'string') found[path.join('.')] = value;
        else walk(value, [...path, name]);
      }
    };
    walk(settings, []);
  }
  return found;
}

const words = (text: string): number => text.split(/\s+/).filter(Boolean).length;
/** Sentence ends: a full stop, question or exclamation mark followed by a space or the end. */
const sentences = (text: string): number => text.match(/[.!?](\s|$)/g)?.length ?? 0;

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  resetDocument();
});

describe('Settings copy', () => {
  it("keeps every setting's help to one sentence of at most 16 words", () => {
    const long = Object.entries(settingTexts('description'))
      .filter(([, text]) => words(text) > 16 || sentences(text) > 1)
      .map(([key, text]) => `${key}: ${text}`);
    expect(long).toEqual([]);
  });

  it('gives details only to a setting that has help', () => {
    const help = settingTexts('description');
    const orphans = Object.keys(settingTexts('details')).filter((key) => !(key in help));
    expect(orphans).toEqual([]);
  });

  it("ends a setting's label line with a Details toggle that opens its details, closed until asked", async () => {
    app = await mountSettingsApp();
    await openSettings(app, 'general');
    const toggle = await waitFor('settings.setting.updates.autoCheck.details.toggle');
    expect(toggle.textContent?.trim()).toBe('Details');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(byTestId('settings.setting.updates.autoCheck.details')?.textContent ?? '').not.toContain(
      'Flatpak',
    );
    toggle.click();
    await settle();
    expect(byTestId('settings.setting.updates.autoCheck.details')?.textContent).toContain('Flatpak');
    // A setting without details has no toggle.
    await openSettings(app, 'editor');
    await waitFor('settings.setting.editor.fontSize');
    expect(byTestId('settings.setting.editor.fontSize.details.toggle')).toBeNull();
  });
});
