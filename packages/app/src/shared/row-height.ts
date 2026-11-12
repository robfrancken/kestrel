import type { Settings } from '@suite/contracts';
import { computed, type ComputedRef } from 'vue';

import { useSettingsStore } from '../shell/stores/settings';

// The height of a row in a sidebar or panel list (WP 3.6, CONS-15): --suite-sidebar-row-height (8 spacing steps:
// 28 px compact, 32 px comfortable, ui-kit styles.css) at a 13 px UI font, scaled with the font size (30 and 34 px at
// the default 14 px since the UI design pass). The data grid and the editors keep their own sizes.
// Virtualized lists need it as a number, so it is computed here rather than read from CSS. The grid's 31 / 36 px rows
// (--suite-row-height) arrive with design-language D4.

const BASE: Record<Settings['appearance.density'], number> = { compact: 28, comfortable: 32 };
const BASE_FONT_SIZE = 13;

export function sidebarRowHeight(density: Settings['appearance.density'], uiFontSize: number): number {
  return Math.round(BASE[density] * (uiFontSize / BASE_FONT_SIZE));
}

export function useSidebarRowHeight(): ComputedRef<number> {
  const settings = useSettingsStore();
  return computed(() =>
    sidebarRowHeight(settings.get('appearance.density'), settings.get('appearance.uiFontSize')),
  );
}
