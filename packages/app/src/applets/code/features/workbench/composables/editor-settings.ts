import { computed, type ComputedRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { PhpEditorSettings } from '../components/PhpEditor';

// The PHP editor's settings from Settings → Editor (spec 03 §12), for the scratchpad tab and the run view alike.

export function usePhpEditorSettings(): ComputedRef<PhpEditorSettings> {
  const settings = useSettingsStore();
  return computed(() => {
    const s = settings.settings;
    return {
      fontFamily: s['editor.fontFamily'],
      fontSize: s['editor.fontSize'],
      tabSize: s['editor.tabSize'],
      lineNumbers: s['editor.lineNumbers'],
      wordWrap: s['editor.wordWrap'],
      autocomplete: s['editor.autocomplete'],
    };
  });
}
