<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '#app/shell/use-shell';
import { pageIconOf } from '../composables/icons';
import { groupedPages, type SettingsPage } from '../composables/pages';

// The index of settings pages on the left (UI design pass §2, Settings v2), in its five groups, each page with a grey
// icon; the selected page is raised in white with its icon in the text colour. Up and Down move
// between pages. Each entry lists the ids of the sections its page holds (`data-sections`), so a test can find a
// section's page.
const props = defineProps<{
  pages: readonly SettingsPage[];
  active: string | null;
  title: (page: SettingsPage) => string;
}>();
const emit = defineEmits<{ select: [id: string] }>();
const { t } = useI18n();
const shell = useShellInternal();
const iconOf = (page: SettingsPage) => pageIconOf(page, shell.registry.applets);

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
        class="group/page text-text-2 hover:bg-accent-soft hover:text-text focus-visible:ring-ring aria-[current=page]:bg-background aria-[current=page]:text-text dark:aria-[current=page]:bg-surface-3 flex min-h-[34px] items-center gap-2.5 rounded-[9px] px-2.5 py-1.5 text-left text-sm outline-none focus-visible:ring-2 aria-[current=page]:font-medium aria-[current=page]:shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)]"
        :data-testid="`settings.sections.${page.id}`"
        :data-sections="page.sections.map((s) => s.id).join(' ')"
        @click="emit('select', page.id)"
      >
        <component
          :is="iconOf(page)"
          class="size-4 shrink-0"
          :class="page.id === active ? 'text-text' : 'text-text-3'"
          aria-hidden="true"
        />
        <span class="min-w-0 break-words">{{ title(page) }}</span>
      </button>
    </div>
  </nav>
</template>
