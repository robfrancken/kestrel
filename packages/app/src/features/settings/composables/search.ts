import type { SettingKey } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import type { SettingsSectionDefinition } from '../../../shell/types';

// Settings search (WP 2.7 item 1): a setting matches when every word of the query appears in its label or its key; a
// section matches by its title too.

export interface SectionMatch {
  section: SettingsSectionDefinition;
  /** The section's matching keys; all of them when the query is empty or the title matched. */
  keys: SettingKey[];
}

export interface SettingText {
  label(key: SettingKey): string;
  description(key: SettingKey): string;
  title(section: SettingsSectionDefinition): string;
}

const words = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

export function searchSettings(
  sections: readonly SettingsSectionDefinition[],
  query: string,
  text: SettingText,
): SectionMatch[] {
  const wanted = words(query);
  const matches = (haystack: string): boolean => {
    const lower = haystack.toLowerCase();
    return wanted.every((word) => lower.includes(word));
  };
  if (wanted.length === 0) return sections.map((section) => ({ section, keys: [...(section.keys ?? [])] }));
  return sections.flatMap((section) => {
    const all = section.keys ?? [];
    if (matches(text.title(section))) return [{ section, keys: [...all] }];
    const keys = all.filter((key) => matches(`${text.label(key)} ${key}`));
    return keys.length > 0 ? [{ section, keys }] : [];
  });
}

/** Labels and descriptions of settings from `settings.setting.<key>.*`; the key itself when a label is missing. */
export function useSettingText(): SettingText {
  const i18n = useI18n();
  const message = (key: string, fallback: string): string => (i18n.te(key) ? i18n.t(key) : fallback);
  return {
    label: (key) => message(`settings.setting.${key}.label`, key),
    description: (key) => message(`settings.setting.${key}.description`, ''),
    title: (section) => message(section.title, section.title),
  };
}
