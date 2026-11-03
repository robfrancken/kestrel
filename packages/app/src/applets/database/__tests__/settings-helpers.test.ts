import { describe, expect, it } from 'vitest';

import { englishCatalog } from '#app/i18n';
import { discoverFeatureLocales } from '#app/shell/registry';
import type { FeatureDefinition } from '#app/shell/types';

// UI clarity, pass 2: every Settings entry this applet registers says what it changes, where it applies and, when that
// isn't obvious, what its extremes do. That text is the entry's helper, `settings.setting.<key>.description`, which
// Settings shows under the entry and searches. The features are read from the folder, so a new entry fails here until
// it has a helper.

const modules = import.meta.glob<{ default: FeatureDefinition }>('../features/*/feature.ts', { eager: true });
const entries = Object.values(modules).flatMap(({ default: feature }) =>
  (feature.settingsSections ?? []).flatMap((section) =>
    (section.keys ?? []).map((key) => [section.id, key] as const),
  ),
);

const catalog = englishCatalog(discoverFeatureLocales());
const textOf = (key: string): { label?: unknown; description?: unknown } => {
  let node: unknown = (catalog['settings'] as Record<string, unknown> | undefined)?.['setting'];
  for (const part of key.split('.')) node = (node as Record<string, unknown> | undefined)?.[part];
  return node ?? {};
};

describe('database settings entry helpers', () => {
  it('finds the entries', () => {
    expect(entries.length).toBeGreaterThan(0);
  });

  it.each(entries)('%s: %s has a helper that says more than its label', (_section, key) => {
    const { label, description } = textOf(key);
    expect(typeof description === 'string' ? description.trim() : '', key).not.toBe('');
    expect(description, key).not.toBe(label);
  });
});
