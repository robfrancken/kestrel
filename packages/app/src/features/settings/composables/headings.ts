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
