<script setup lang="ts">
import { CommonCard } from '@suite/ui-kit';
import { computed } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';

// The Code editor page's sample (board SetEditor v2): two lines of SQL in the editor's font and size and its colours,
// so a change to Font or Size shows at once. Decoration: the settings under it say what they are.
const settings = useSettingsStore();
/** The sample: SQL, never translated, as tokens with their editor colour. */
const LINES: readonly (readonly { text: string; tone?: 'keyword' | 'string' | 'operator' }[])[] = [
  [
    { text: 'select', tone: 'keyword' },
    { text: ' id, total ' },
    { text: 'from', tone: 'keyword' },
    { text: ' orders' },
  ],
  [
    { text: 'where', tone: 'keyword' },
    { text: ' status = ' },
    { text: "'paid'", tone: 'string' },
    { text: ';', tone: 'operator' },
  ],
];
const TONE = {
  keyword: 'text-editor-keyword',
  string: 'text-editor-string',
  operator: 'text-editor-operator',
} as const;
const font = computed(() => ({
  fontFamily: settings.settings['editor.fontFamily'] || 'var(--suite-font-mono)',
  fontSize: `${settings.settings['editor.fontSize']}px`,
}));
</script>

<template>
  <CommonCard class="gap-1 px-4 py-3.5" aria-hidden="true" data-testid="settings.editor.preview">
    <div
      v-for="(line, index) in LINES"
      :key="index"
      class="flex gap-4 leading-relaxed whitespace-pre"
      :style="font"
      translate="no"
    >
      <span class="text-text-3 w-4 text-right select-none">{{ index + 1 }}</span>
      <span
        ><span v-for="(token, at) in line" :key="at" :class="token.tone ? TONE[token.tone] : undefined">{{
          token.text
        }}</span></span
      >
    </div>
  </CommonCard>
</template>
