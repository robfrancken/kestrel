<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';

// A card on Home (home design §3, design-language cards): a button on surface-1 with a hairline border and the card
// radius, its content left-aligned. The active one (the window's Project) has the accent fill and ring, as the rail's
// active tile does. Lives in a HomeCards list.
defineProps<{ testid: string; active?: boolean }>();
const emit = defineEmits<{ click: [] }>();
</script>

<template>
  <li class="min-w-0">
    <CommonButton
      variant="ghost"
      class="border-line bg-surface-1 hover:bg-surface-3 dark:hover:bg-surface-3 h-auto w-full flex-col items-stretch justify-start gap-1.5 rounded-[var(--suite-radius-card)] border p-3 text-left font-normal whitespace-normal"
      :class="active ? 'bg-accent-soft shadow-[inset_0_0_0_1px_var(--accent-ring)]' : ''"
      :aria-current="active ? 'true' : undefined"
      :data-testid="testid"
      @click="emit('click')"
    >
      <slot />
    </CommonButton>
  </li>
</template>
