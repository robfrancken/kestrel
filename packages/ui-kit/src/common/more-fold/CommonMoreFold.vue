<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): the quiet disclosure rarely used settings fold under. Its button names
// what's inside ("More: SSH keep-alive, sessions per connection"); it is a real button, so Enter and Space work, and
// reka-ui's collapsible gives it aria-expanded and aria-controls. `open` is a v-model, closed by default. `size="xs"`
// is the smaller one a setting row's "Details" uses under its line of help.
import { ChevronRight } from '@lucide/vue';
import { useAttrs } from 'vue';

import { childTestId } from '../child-test-id';
import { CommonCollapsible, CommonCollapsibleContent, CommonCollapsibleTrigger } from '../collapsible';

defineOptions({ inheritAttrs: false });
const { size = 'sm' } = defineProps<{ label: string; size?: 'sm' | 'xs' }>();
const open = defineModel<boolean>('open', { default: false });
const attrs = useAttrs();
</script>

<template>
  <CommonCollapsible v-model:open="open" data-slot="more-fold" v-bind="attrs">
    <CommonCollapsibleTrigger as-child>
      <button
        type="button"
        :data-testid="childTestId(attrs, 'toggle')"
        :data-size="size"
        class="text-text-2 hover:text-text focus-visible:ring-ring/50 inline-flex items-center rounded-sm outline-none focus-visible:ring-3"
        :class="size === 'xs' ? 'gap-1 text-xs' : 'gap-1.5 text-sm'"
      >
        <ChevronRight
          aria-hidden="true"
          class="shrink-0 transition-transform motion-reduce:transition-none"
          :class="[size === 'xs' ? 'size-3' : 'size-3.5', { 'rotate-90': open }]"
        />
        <span>{{ label }}</span>
      </button>
    </CommonCollapsibleTrigger>
    <CommonCollapsibleContent data-slot="more-fold-content" :class="size === 'xs' ? 'pt-1' : 'pt-2'">
      <slot />
    </CommonCollapsibleContent>
  </CommonCollapsible>
</template>
