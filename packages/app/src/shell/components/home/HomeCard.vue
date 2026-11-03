<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';

// A card on Home (approved canvas): surface-1 with a hairline border and the card radius, lifting to surface-3 on hover.
// The whole card is one button; `stack` lays its content out in rows (a Project), `row` in one 58 px line (a Server).
// The active one (the window's Project) has the accent fill, its ring and the selection bar, as the rail's current tile
// does. Quick actions (the `actions` slot) sit over its top right, beside the button rather than in it, and show while
// the card is hovered or holds the focus. Lives in a HomeCards list. `title` says what pressing the card does.
defineProps<{ testid: string; active?: boolean; layout?: 'stack' | 'row'; title?: string }>();
const emit = defineEmits<{ click: [] }>();
</script>

<template>
  <li
    class="group/card relative min-w-0 rounded-xl border"
    :class="
      active
        ? 'bg-accent-soft border-transparent shadow-[inset_0_0_0_1px_var(--accent-ring)]'
        : 'border-line bg-surface-1 hover:border-line-strong hover:bg-surface-3'
    "
  >
    <span
      v-if="active"
      class="bg-selection-bar pointer-events-none absolute top-4 left-0 h-[30px] w-[2px] rounded-r-[2px]"
      aria-hidden="true"
      :data-testid="`${testid}.bar`"
    />
    <CommonButton
      variant="ghost"
      class="h-auto w-full items-stretch justify-start rounded-xl text-left font-normal whitespace-normal hover:bg-transparent dark:hover:bg-transparent"
      :class="
        layout === 'row'
          ? 'min-h-[58px] flex-row items-center gap-3.5 px-4 py-2'
          : 'flex-col gap-[13px] px-4 pt-4 pb-3.5'
      "
      :aria-current="active ? 'true' : undefined"
      :title="title"
      :data-testid="testid"
      @click="emit('click')"
    >
      <slot />
    </CommonButton>
    <div
      v-if="$slots.actions"
      class="absolute top-[calc(var(--spacing)*4+2px)] right-4 flex gap-1 opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100"
      :data-testid="`${testid}.actions`"
    >
      <slot name="actions" />
    </div>
  </li>
</template>
