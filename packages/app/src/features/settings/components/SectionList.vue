<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import type { SettingsSectionDefinition } from '../../../shell/types';
import { useSettingText } from '../composables/search';

// The section list on the left (WP 2.7 item 1). Up and Down move between sections.
defineProps<{ sections: readonly SettingsSectionDefinition[]; active: string | null }>();
const emit = defineEmits<{ select: [id: string] }>();
const text = useSettingText();
const { t } = useI18n();

function move(event: KeyboardEvent, delta: number): void {
  const buttons = [
    ...((event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button') ?? []),
  ];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  const next = buttons[(index + delta + buttons.length) % buttons.length];
  next?.focus();
}
</script>

<template>
  <nav
    :aria-label="t('settings.sectionsLabel')"
    class="flex flex-col gap-0.5"
    data-testid="settings.sections"
    @keydown.down.prevent="move($event, 1)"
    @keydown.up.prevent="move($event, -1)"
  >
    <button
      v-for="section in sections"
      :key="section.id"
      type="button"
      :aria-current="section.id === active ? 'page' : undefined"
      class="hover:bg-accent focus-visible:ring-ring aria-[current=page]:bg-accent aria-[current=page]:text-accent-foreground rounded-md px-2 py-1.5 text-left outline-none focus-visible:ring-2"
      :data-testid="`settings.sections.${section.id}`"
      @click="emit('select', section.id)"
    >
      {{ text.title(section) }}
    </button>
  </nav>
</template>
