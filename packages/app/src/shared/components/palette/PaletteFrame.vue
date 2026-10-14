<script setup lang="ts">
import {
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogTitle,
  CommonInput,
} from '@suite/ui-kit';
import { Search } from '@lucide/vue';
import { provide, toRef, useTemplateRef } from 'vue';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useActiveOptionInView } from '#app/shared/composables/listbox';
import PaletteFooter from './PaletteFooter.vue';
import { PALETTE_POINTER, type PaletteHint, type PaletteScope } from './types';

// The palette frame (design-language design §3 item 6), shared by the command palette and Open Anything: a dialog
// 660 px wide near the top, the 17 px input as a combobox over the listbox of groups (the default slot), the scope pill,
// and footer keycaps. The owner keeps the matching, the highlight and the keys; the frame keeps the active option in
// view and guards the options' hover against a list scrolling under a still pointer.
const props = defineProps<{
  title: string;
  placeholder: string;
  scope: PaletteScope | null;
  hints: readonly PaletteHint[];
  listId: string;
  activeDescendant: string | undefined;
  /** The test id prefix: `<testid>`, `<testid>.input`, `<testid>.list`, `<testid>.scope`. */
  testid: string;
}>();
const open = defineModel<boolean>('open', { required: true });
const query = defineModel<string>('query', { required: true });
const emit = defineEmits<{ keydown: [event: KeyboardEvent] }>();

const { pointerMoved } = useActiveOptionInView(
  useTemplateRef<HTMLElement>('list'),
  toRef(props, 'activeDescendant'),
);
provide(PALETTE_POINTER, pointerMoved);
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent
      class="bg-surface-2 border-line top-[110px] max-h-[calc(100%-140px)] translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-lg p-0 duration-[var(--suite-motion-slow)] sm:max-w-[660px]"
      :show-close-button="false"
      :data-testid="testid"
    >
      <CommonDialogTitle class="sr-only">{{ title }}</CommonDialogTitle>
      <CommonDialogDescription class="sr-only">{{ placeholder }}</CommonDialogDescription>
      <div class="border-line flex h-[58px] items-center gap-3 border-b px-4">
        <Search class="text-text-3 size-[18px] shrink-0" aria-hidden="true" />
        <CommonInput
          v-model="query"
          class="text-palette md:text-palette h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
          :placeholder="placeholder"
          role="combobox"
          aria-expanded="true"
          :aria-label="title"
          :aria-controls="listId"
          :aria-activedescendant="activeDescendant"
          :data-testid="`${testid}.input`"
          @keydown="emit('keydown', $event)"
        />
        <span v-if="scope" class="flex max-w-56 shrink-0" :data-testid="`${testid}.scope`">
          <EnvironmentBadge class="max-w-full" :environment="scope.tag" :label="scope.label" />
        </span>
      </div>
      <div
        :id="listId"
        ref="list"
        role="listbox"
        class="flex max-h-[420px] min-h-0 flex-col gap-0.5 overflow-y-auto p-2"
        :data-testid="`${testid}.list`"
      >
        <slot />
        <slot name="empty" />
      </div>
      <PaletteFooter :hints="hints" />
    </CommonDialogContent>
  </CommonDialog>
</template>
