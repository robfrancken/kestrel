import { describe, expect, it } from 'vitest';

import feature from '../feature';
import en from '../locales/en.json';

// UI clarity, pass 2 (2026-11-03): every Settings entry the applet registers says what it changes, where it applies
// and, when that isn't obvious, what its extremes do. That text is the entry's helper,
// `settings.setting.<key>.description`. The sections are read from the feature, so a new entry fails here until it
// has a helper.

type Text = { label?: string; description?: string };
const textOf = (key: string): Text | undefined =>
  key
    .split('.')
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en.settings.setting) as
    | Text
    | undefined;
const keys = (feature.settingsSections ?? []).flatMap((s) => (s.keys ?? []).map((key) => [s.id, key] as const));

describe('code settings entry helpers', () => {
  it('finds the entries', () => {
    expect(keys.map(([, key]) => key)).toContain('code.timeoutSeconds');
  });

  it.each(keys)('%s: %s has a helper that says more than its label', (_section, key) => {
    const text = textOf(key);
    expect(text?.description?.trim() ?? '', key).not.toBe('');
    expect(text?.description, key).not.toBe(text?.label);
  });
});
