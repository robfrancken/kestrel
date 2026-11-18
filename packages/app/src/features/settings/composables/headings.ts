import type { SettingKey } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import type { SettingsSectionDefinition } from '#app/shell/types';

/**
 * The small grey heading over the group of `section`'s rows that starts at a key (UI-13), in words; null where no group
 * starts, and everywhere while `searching()`, as a search shows its matches without groups.
 */
export function useGroupHeadings(
  section: () => SettingsSectionDefinition,
  searching: () => boolean,
): (key: SettingKey) => string | null {
  const { t } = useI18n();
  return (key) => {
    const heading = searching() ? undefined : section().headings?.[key];
    return heading === undefined ? null : t(heading);
  };
}

/** One card of a settings page (Settings v2): its group's heading (null before the first), its first key and its keys. */
export interface SettingGroup {
  heading: string | null;
  start: SettingKey;
  keys: SettingKey[];
}

/** `keys` split into the cards their headings start, in order; one card when no key starts a group. */
export function groupKeys(
  keys: readonly SettingKey[],
  headingOf: (key: SettingKey) => string | null,
): SettingGroup[] {
  const found: SettingGroup[] = [];
  for (const key of keys) {
    const heading = headingOf(key);
    const last = found.at(-1);
    if (heading !== null || !last) found.push({ heading, start: key, keys: [key] });
    else last.keys.push(key);
  }
  return found;
}
