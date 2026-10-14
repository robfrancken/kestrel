import { computed, type ComputedRef } from 'vue';

import { useSettingsStore } from '../../../shell/stores/settings';

/** Whether the Projects UI shows: the hidden setting `labs.projects` (suite integration §5.6). */
export function useProjectsFlag(): ComputedRef<boolean> {
  const settings = useSettingsStore();
  return computed(() => settings.settings['labs.projects']);
}
