<script setup lang="ts">
import { onMounted, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import type { Platform } from '../../../services/keybindings';
import { specFromEvent } from '../composables/keymap';

// Records a key combination (WP 2.7 item 4). It keeps the key press to itself, so no command runs and Escape cancels
// recording instead of closing settings.
const props = defineProps<{ platform: Platform }>();
const emit = defineEmits<{ record: [spec: string]; cancel: [] }>();
const { t } = useI18n();
const el = useTemplateRef<HTMLElement>('el');
onMounted(() => el.value?.focus());

function onKeyDown(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
  const plain = !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  if (plain && event.key === 'Escape') {
    emit('cancel');
    return;
  }
  const spec = specFromEvent(event, props.platform);
  if (spec) emit('record', spec);
}
</script>

<template>
  <div
    ref="el"
    tabindex="0"
    role="textbox"
    :aria-label="t('settings.keymap.recorderLabel')"
    class="border-ring bg-muted text-muted-foreground focus-visible:ring-ring rounded-md border border-dashed px-2 py-1 text-xs outline-none focus-visible:ring-2"
    data-testid="settings.keymap.recorder"
    @keydown="onKeyDown"
  >
    {{ t('settings.keymap.recorderHint') }}
  </div>
</template>
