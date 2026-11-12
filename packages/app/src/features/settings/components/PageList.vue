<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import { groupedPages, type SettingsPage } from '../composables/pages';

// The index of settings pages on the left (UI design pass §2), in its five groups. Up and Down move between pages.
// Each entry lists the ids of the sections its page holds (`data-sections`), so a test can find a section's page.
const props = defineProps<{
  pages: readonly SettingsPage[];
  active: string | null;
  title: (page: SettingsPage) => string;
}>();
const emit = defineEmits<{ select: [id: string] }>();
const { t } = useI18n();

function move(event: KeyboardEvent, delta: number): void {
  const buttons = [...(event.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('button')];
  const index = buttons.indexOf(event.target as HTMLButtonElement);
  const next = buttons[(index + delta + buttons.length) % buttons.length];
  next?.focus();
}
</script>

<template>
  <nav
    :aria-label="t('settings.sectionsLabel')"
    class="flex flex-col"
    data-testid="settings.sections"
    @keydown.down.prevent="move($event, 1)"
    @keydown.up.prevent="move($event, -1)"
  >
    <div v-for="group in groupedPages(props.pages)" :key="group.group" class="mb-3 flex flex-col gap-0.5">
      <p class="text-text-3 px-2.5 pb-1 text-xs" :data-testid="`settings.group.${group.group}`">
        {{ t(`settings.group.${group.group}`) }}
      </p>
      <button
        v-for="page in group.pages"
        :key="page.id"
        type="button"
        :aria-current="page.id === active ? 'page' : undefined"
        class="text-text-2 hover:bg-surface-3 hover:text-text focus-visible:ring-ring aria-[current=page]:bg-surface-3 aria-[current=page]:text-text h-8 rounded-md px-2.5 text-left text-sm outline-none focus-visible:ring-2 aria-[current=page]:font-medium"
        :data-testid="`settings.sections.${page.id}`"
        :data-sections="page.sections.map((s) => s.id).join(' ')"
        @click="emit('select', page.id)"
      >
        {{ title(page) }}
      </button>
    </div>
  </nav>
</template>
