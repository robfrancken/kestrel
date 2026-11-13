<script setup lang="ts">
import { CommonCard } from '@suite/ui-kit';
import { computed } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';

// The Code editor page's sample (board SetEditor v2): two lines of SQL in the editor's font and size and its colours,
// so a change to Font or Size shows at once. Decoration: the settings under it say what they are.
const settings = useSettingsStore();
const font = computed(() => ({
  fontFamily: settings.settings['editor.fontFamily'] || 'var(--suite-font-mono)',
  fontSize: `${settings.settings['editor.fontSize']}px`,
}));
</script>

<template>
  <CommonCard class="gap-1 px-4 py-3.5" aria-hidden="true" data-testid="settings.editor.preview">
    <div class="flex gap-4 leading-relaxed" :style="font" translate="no">
      <span class="text-text-3 w-4 text-right select-none">1</span>
      <span
        ><span class="text-editor-keyword">select</span> id, total
        <span class="text-editor-keyword">from</span> orders</span
      >
    </div>
    <div class="flex gap-4 leading-relaxed" :style="font" translate="no">
      <span class="text-text-3 w-4 text-right select-none">2</span>
      <span
        ><span class="text-editor-keyword">where</span> status = <span class="text-editor-string">'paid'</span
        ><span class="text-editor-operator">;</span></span
      >
    </div>
  </CommonCard>
</template>
