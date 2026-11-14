import { describe, expect, it } from 'vitest';

import { discoverFeatureLocales, discoverFeatures } from '../registry';

// UI clarity, pass 2: every Settings entry a suite-wide feature registers says what it changes, where it applies and,
// when that isn't obvious, what its extremes do, as the shell's own sections do (features/settings, entry-helpers). That
// text is the entry's helper, `settings.setting.<key>.description`, in the feature's own catalog. The sections are read
// from the features, so a new entry fails here until it has a helper. UI design pass §2 (2026-11-12): a row has "one
// sentence of help where it adds something": a number that shows its unit (13 px) needs none.

type Text = { label?: string; description?: string; unit?: string };
type Tree = Record<string, unknown>;

const catalogs = discoverFeatureLocales() as Tree[];

function textOf(key: string): Text | undefined {
  const [group = '', ...rest] = key.split('.');
  for (const catalog of catalogs) {
    const settings = (catalog['settings'] as Tree | undefined)?.['setting'] as Tree | undefined;
    const text = (settings?.[group] as Tree | undefined)?.[rest.join('.')] as Text | undefined;
    if (text?.label !== undefined || text?.description !== undefined) return text;
  }
  return undefined;
}

const entries = discoverFeatures()
  .filter((entry) => entry.applet === null)
  .flatMap(({ feature }) =>
    (feature.settingsSections ?? []).flatMap((section) =>
      (section.keys ?? []).map((key) => [feature.id, section.id, key] as const),
    ),
  );

describe('suite-wide features’ Settings entries', () => {
  it('finds the entries of the features outside Settings', () => {
    expect(entries.filter(([feature]) => feature !== 'settings').map(([, , key]) => key)).toEqual(
      expect.arrayContaining(['ai.maxContextTokens', 'mcp.maxRows']),
    );
  });

  it.each(entries)('%s, %s: %s has a helper that says more than its label', (_feature, _section, key) => {
    const text = textOf(key);
    if (text?.unit !== undefined && !text.description) return;
    expect(text?.description?.trim() ?? '', key).not.toBe('');
    expect(text?.description, key).not.toBe(text?.label);
  });
});
