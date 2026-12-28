<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): the quiet disclosure rarely used settings fold under. Its button names
// what's inside ("More: SSH keep-alive, sessions per connection"); it is a real button, so Enter and Space work, and
// reka-ui's collapsible gives it aria-expanded and aria-controls. `open` is a v-model, closed by default. `chips` (the
// UI polish pass, 2026-12-24; board NebAdd) name what's inside as chips after the label ("More  TLS  Port").
import { ChevronRight } from '@lucide/vue';
import { useAttrs } from 'vue';

import { CommonChip } from '../chip';
import { childTestId } from '../child-test-id';
import { CommonCollapsible, CommonCollapsibleContent, CommonCollapsibleTrigger } from '../collapsible';

defineOptions({ inheritAttrs: false });
defineProps<{ label: string; chips?: readonly string[] }>();
const open = defineModel<boolean>('open', { default: false });
const attrs = useAttrs();
</script>

<template>
  <CommonCollapsible v-model:open="open" data-slot="more-fold" v-bind="attrs">
    <CommonCollapsibleTrigger as-child>
      <button
        type="button"
        :data-testid="childTestId(attrs, 'toggle')"
        class="text-text-2 hover:text-text focus-visible:ring-ring/50 inline-flex flex-wrap items-center gap-1.5 rounded-sm text-left text-sm outline-none focus-visible:ring-3"
      >
        <ChevronRight
          aria-hidden="true"
          class="size-3.5 shrink-0 transition-transform motion-reduce:transition-none"
          :class="{ 'rotate-90': open }"
        />
        <span :class="chips?.length ? 'me-1' : undefined">{{ label }}</span>
        <CommonChip v-for="chip in chips" :key="chip">{{ chip }}</CommonChip>
      </button>
    </CommonCollapsibleTrigger>
    <CommonCollapsibleContent data-slot="more-fold-content" class="pt-2">
      <slot />
    </CommonCollapsibleContent>
  </CommonCollapsible>
</template>
