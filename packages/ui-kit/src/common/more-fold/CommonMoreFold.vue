<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): the quiet disclosure rarely used settings fold under. Its button names
// what's inside ("More: SSH keep-alive, sessions per connection"); it is a real button, so Enter and Space work, and
// reka-ui's collapsible gives it aria-expanded and aria-controls. `open` is a v-model, closed by default.
import { ChevronRight } from '@lucide/vue';
import { useAttrs } from 'vue';

import { childTestId } from '../child-test-id';
import { CommonCollapsible, CommonCollapsibleContent, CommonCollapsibleTrigger } from '../collapsible';

defineOptions({ inheritAttrs: false });
defineProps<{ label: string }>();
const open = defineModel<boolean>('open', { default: false });
const attrs = useAttrs();
</script>

<template>
  <CommonCollapsible v-model:open="open" data-slot="more-fold" v-bind="attrs">
    <CommonCollapsibleTrigger as-child>
      <button
        type="button"
        :data-testid="childTestId(attrs, 'toggle')"
        class="text-text-2 hover:text-text focus-visible:ring-ring/50 inline-flex items-center gap-1.5 rounded-sm text-sm outline-none focus-visible:ring-3"
      >
        <ChevronRight
          aria-hidden="true"
          class="size-3.5 shrink-0 transition-transform motion-reduce:transition-none"
          :class="{ 'rotate-90': open }"
        />
        <span>{{ label }}</span>
      </button>
    </CommonCollapsibleTrigger>
    <CommonCollapsibleContent data-slot="more-fold-content" class="pt-2">
      <slot />
    </CommonCollapsibleContent>
  </CommonCollapsible>
</template>
