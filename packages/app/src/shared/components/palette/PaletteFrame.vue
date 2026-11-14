<script setup lang="ts">
import {
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogTitle,
  CommonInput,
  CommonKbd,
} from '@suite/ui-kit';
import { Search } from '@lucide/vue';
import { provide, toRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { useActiveOptionInView } from '#app/shared/composables/listbox';
import PaletteFooter from './PaletteFooter.vue';
import { PALETTE_POINTER, type PaletteHint, type PaletteScope } from './types';

// The palette frame (design-language design §3 item 6; UI design pass v2, board ShellPalette), shared by the command
// palette and Open Anything: a white panel 600 px wide near the top, the 16 px input as a combobox over the listbox of
// groups (the default slot), the scope pill and the esc keycap, and footer keycaps. The owner keeps the matching, the highlight and the keys; the frame keeps the active option in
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
const { t } = useI18n();

const { pointerMoved } = useActiveOptionInView(
  useTemplateRef<HTMLElement>('list'),
  toRef(props, 'activeDescendant'),
);
provide(PALETTE_POINTER, pointerMoved);
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent
      class="bg-background dark:bg-surface-2 top-[80px] max-h-[calc(100%-110px)] translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden rounded-[14px] border-0 p-2 shadow-[0_0_0_1px_var(--border),0_16px_40px_var(--shadow)] duration-[var(--suite-motion-slow)] sm:max-w-[600px]"
      :show-close-button="false"
      :data-testid="testid"
    >
      <CommonDialogTitle class="sr-only">{{ title }}</CommonDialogTitle>
      <CommonDialogDescription class="sr-only">{{ placeholder }}</CommonDialogDescription>
      <div class="border-line-faint flex h-[50px] items-center gap-2.5 border-b px-2.5 pb-0.5">
        <Search class="text-text-3 size-[18px] shrink-0" aria-hidden="true" />
        <CommonInput
          v-model="query"
          class="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent px-0 text-[calc(var(--suite-ui-font-size)*16/14)] shadow-none focus-visible:ring-0 md:text-[calc(var(--suite-ui-font-size)*16/14)] dark:bg-transparent"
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
        <CommonKbd class="shrink-0" aria-hidden="true" :data-testid="`${testid}.esc`">{{
          t('shell.palette.esc')
        }}</CommonKbd>
      </div>
      <div
        :id="listId"
        ref="list"
        role="listbox"
        class="flex max-h-[440px] min-h-0 flex-col gap-0.5 overflow-y-auto pt-0.5"
        :data-testid="`${testid}.list`"
      >
        <slot />
        <slot name="empty" />
      </div>
      <PaletteFooter :hints="hints" />
    </CommonDialogContent>
  </CommonDialog>
</template>
