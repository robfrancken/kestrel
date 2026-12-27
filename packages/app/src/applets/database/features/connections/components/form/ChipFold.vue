<script setup lang="ts">
import {
  CommonChip,
  CommonCollapsible,
  CommonCollapsibleContent,
  CommonCollapsibleTrigger,
} from '@suite/ui-kit';
import { ChevronRight } from '@lucide/vue';

// The connection form's "More" (board NebAdd): CommonMoreFold's quiet disclosure, its button naming what's inside as
// chips after the word ("More  TLS  Safe mode  Group…"). A real button, so Enter and Space work; reka-ui's collapsible
// gives it aria-expanded and aria-controls. `open` is a v-model; the toggle's test id is `<testId>.toggle`.
defineProps<{ label: string; chips: readonly string[]; testId: string }>();
const open = defineModel<boolean>('open', { default: false });
</script>

<template>
  <CommonCollapsible v-model:open="open" :data-testid="testId">
    <CommonCollapsibleTrigger as-child>
      <button
        type="button"
        :data-testid="`${testId}.toggle`"
        class="text-text-2 hover:text-text focus-visible:ring-ring/50 inline-flex flex-wrap items-center gap-1.5 rounded-sm text-left text-sm outline-none focus-visible:ring-3"
      >
        <ChevronRight
          aria-hidden="true"
          class="size-3.5 shrink-0 transition-transform motion-reduce:transition-none"
          :class="{ 'rotate-90': open }"
        />
        <span class="me-1">{{ label }}</span>
        <CommonChip v-for="chip in chips" :key="chip">{{ chip }}</CommonChip>
      </button>
    </CommonCollapsibleTrigger>
    <CommonCollapsibleContent class="pt-2">
      <slot />
    </CommonCollapsibleContent>
  </CommonCollapsible>
</template>
