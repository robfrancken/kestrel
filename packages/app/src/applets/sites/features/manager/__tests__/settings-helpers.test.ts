import { describe, expect, it } from 'vitest';

import feature from '../feature';
import en from '../locales/en.json';

// UI clarity, pass 2 (2026-11-03): every Settings entry the applet registers says what it changes, where it applies
// and, when that isn't obvious, what its extremes do. That text is the entry's helper,
// `settings.setting.<key>.description`. The sections are read from the feature, so a new entry fails here until it
// has a helper.

const settingText = en.settings.setting as Record<
  string,
  Record<string, { label?: string; description?: string }>
>;
const textOf = (key: string): { label?: string; description?: string } | undefined => {
  const [group = '', ...rest] = key.split('.');
  return settingText[group]?.[rest.join('.')];
};
const keys = (feature.settingsSections ?? []).flatMap((s) =>
  (s.keys ?? []).map((key) => [s.id, key] as const),
);

describe('sites settings entry helpers', () => {
  it('finds the entries', () => {
    expect(keys.length).toBeGreaterThan(0);
  });

  it.each(keys)('%s: %s has a helper that says more than its label', (_section, key) => {
    const text = textOf(key);
    expect(text?.description?.trim() ?? '', key).not.toBe('');
    expect(text?.description, key).not.toBe(text?.label);
  });
});
