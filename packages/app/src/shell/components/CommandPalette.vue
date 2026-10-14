<script setup lang="ts">
import {
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogTitle,
  CommonInput,
} from '@suite/ui-kit';
import { computed, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { fuzzyMatch } from '../../services/fuzzy';
import ShortcutHint from '../../shared/components/ShortcutHint.vue';
import { useActiveOptionInView } from '../../shared/composables/listbox';
import { useShellInternal } from '../use-shell';

// The command palette (WP 0.4 item 7): fuzzy search over every available command, grouped by category, with
// shortcuts. Arrow keys move, Enter runs, Escape closes.
const shell = useShellInternal();
const i18n = useI18n();
const { t } = i18n;
const query = shallowRef('');
const highlighted = shallowRef(0);

const label = (key: string): string => (i18n.te(key) ? t(key) : key);

const matches = computed(() => {
  if (!shell.palette.value) return [];
  return shell.commands
    .paletteCommands()
    .flatMap((command) => {
      const category = command.category ? label(command.category) : '';
      const title = label(command.title);
      const match = fuzzyMatch(`${category} ${title}`, query.value) ?? fuzzyMatch(title, query.value);
      return match ? [{ command, title, category, score: match.score }] : [];
    })
    .sort((a, b) =>
      query.value === ''
        ? a.category.localeCompare(b.category) || a.title.localeCompare(b.title)
        : b.score - a.score,
    );
});

const groups = computed(() => {
  const byCategory = new Map<string, typeof matches.value>();
  for (const item of matches.value)
    byCategory.set(item.category, [...(byCategory.get(item.category) ?? []), item]);
  let index = 0;
  return [...byCategory.entries()].map(([category, items]) => ({
    category,
    items: items.map((item) => ({ ...item, index: index++ })),
  }));
});
const flat = computed(() => groups.value.flatMap((g) => g.items));
const activeId = computed(() => {
  const item = flat.value[highlighted.value];
  return item ? `shell-palette-${item.index}` : undefined;
});
const { pointerMoved } = useActiveOptionInView(useTemplateRef<HTMLElement>('list'), activeId);

watch(query, () => (highlighted.value = 0));
watch(
  () => shell.palette.value,
  (open) => {
    if (open) {
      query.value = '';
      highlighted.value = 0;
      shell.context.set('focus', 'palette');
    } else if (shell.context.get('focus') === 'palette') shell.context.set('focus', 'other');
  },
);

function run(index: number): void {
  const item = flat.value[index];
  if (!item) return;
  shell.palette.value = false;
  void shell.commands.run(item.command.id, undefined, 'palette').catch((error: unknown) => {
    shell.toasts.show({
      kind: 'error',
      title: label(item.command.title),
      description: error instanceof Error ? error.message : String(error),
    });
  });
}

function onKeydown(event: KeyboardEvent): void {
  const count = flat.value.length;
  if (event.key === 'ArrowDown' && count > 0) highlighted.value = (highlighted.value + 1) % count;
  else if (event.key === 'ArrowUp' && count > 0) highlighted.value = (highlighted.value - 1 + count) % count;
  else if (event.key === 'Enter') run(highlighted.value);
  else return;
  event.preventDefault();
}

function hover(event: MouseEvent, index: number): void {
  if (pointerMoved(event)) highlighted.value = index;
}
</script>

<template>
  <CommonDialog :open="shell.palette.value" @update:open="(open: boolean) => (shell.palette.value = open)">
    <CommonDialogContent
      class="top-24 translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg"
      :show-close-button="false"
      data-testid="shell.palette"
    >
      <CommonDialogTitle class="sr-only">{{ t('shell.palette.title') }}</CommonDialogTitle>
      <CommonDialogDescription class="sr-only">{{ t('shell.palette.placeholder') }}</CommonDialogDescription>
      <CommonInput
        v-model="query"
        class="rounded-none border-0 border-b shadow-none focus-visible:ring-0"
        :placeholder="t('shell.palette.placeholder')"
        role="combobox"
        aria-expanded="true"
        :aria-label="t('shell.palette.title')"
        aria-controls="shell-palette-list"
        :aria-activedescendant="activeId"
        data-testid="shell.palette.input"
        @keydown="onKeydown"
      />
      <div
        id="shell-palette-list"
        ref="list"
        role="listbox"
        class="max-h-80 overflow-y-auto p-1"
        data-testid="shell.palette.list"
      >
        <p
          v-if="flat.length === 0"
          class="text-muted-foreground p-4 text-center text-sm"
          data-testid="shell.palette.empty"
        >
          {{ t('shell.palette.empty') }}
        </p>
        <div v-for="group in groups" :key="group.category" role="group" :aria-label="group.category">
          <div v-if="group.category" class="text-muted-foreground px-2 pt-2 pb-1 text-xs">
            {{ group.category }}
          </div>
          <div
            v-for="item in group.items"
            :id="`shell-palette-${item.index}`"
            :key="item.command.id"
            role="option"
            :aria-selected="item.index === highlighted"
            class="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm"
            :class="item.index === highlighted ? 'bg-accent text-accent-foreground' : ''"
            :data-testid="`shell.palette.item.${item.command.id}`"
            @mousemove="hover($event, item.index)"
            @click="run(item.index)"
          >
            <component :is="item.command.icon" v-if="item.command.icon" class="size-4" />
            <span class="truncate">{{ item.title }}</span>
            <ShortcutHint class="ml-auto" :command-id="item.command.id" />
          </div>
        </div>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>
