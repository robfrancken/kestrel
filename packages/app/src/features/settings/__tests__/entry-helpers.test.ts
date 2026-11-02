import { describe, expect, it } from 'vitest';

import type { SettingsSectionDefinition } from '#app/shell/types';
import en from '../locales/en.json';

// UI clarity (2026-11-03): every entry in the shell's own Settings sections says what it changes, where it applies and,
// when that isn't obvious, what its extremes do. That text is the entry's helper, `settings.setting.<key>.description`.
// The sections are read from the folder, so a new section, or a new entry in one, fails here until it has a helper.

const modules = import.meta.glob<Record<string, unknown>>('../sections/*.ts', { eager: true });
const sections = Object.values(modules).flatMap((module) =>
  Object.values(module).filter(
    (value): value is SettingsSectionDefinition =>
      typeof value === 'object' && value !== null && 'id' in value && 'title' in value,
  ),
);

const settingText = en.settings.setting as Record<
  string,
  Record<string, { label?: string; description?: string }>
>;
const textOf = (key: string): { label?: string; description?: string } | undefined => {
  const [group = '', ...rest] = key.split('.');
  return settingText[group]?.[rest.join('.')];
};

describe('settings entry helpers', () => {
  it('finds every section the shell owns', () => {
    expect(sections.map((s) => s.id).sort()).toEqual([
      'appearance',
      'connections',
      'editor',
      'general',
      'grid',
      'history',
      'keymap',
      'privacy',
      'protection',
    ]);
  });

  it.each(sections.flatMap((s) => (s.keys ?? []).map((key) => [s.id, key] as const)))(
    '%s: %s has a helper that says more than its label',
    (_section, key) => {
      const text = textOf(key);
      expect(text?.description?.trim() ?? '', key).not.toBe('');
      expect(text?.description, key).not.toBe(text?.label);
    },
  );
});
