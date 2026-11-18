<script setup lang="ts">
// Written by hand (UI design pass §1b): a v2 card of rows, such as recent things, waiting things, deploys or findings.
// A 600-weight title (`title`, a heading), a grey count (`count`), an optional ghost action on the right (the `action`
// slot), then the rows (the default slot: CommonListRows, usually in a list).
import { useId } from 'vue';

import { CARD_V2 } from '#ui-kit/lib/variants';

const { title, count } = defineProps<{ title: string; count?: number | string }>();
const headingId = useId();
</script>

<template>
  <section
    data-slot="list-card"
    class="min-w-0 px-[6px] py-[12px]"
    :class="CARD_V2"
    :aria-labelledby="headingId"
  >
    <div class="flex min-h-[30px] items-center justify-between gap-3 px-3 pt-1 pb-1.5">
      <h2 :id="headingId" class="text-text m-0 truncate text-sm font-semibold">
        {{ title
        }}<span
          v-if="count !== undefined"
          data-slot="list-card-count"
          class="text-text-3 ml-1.5 font-normal"
          >{{ count }}</span
        >
      </h2>
      <div v-if="$slots.action" data-slot="list-card-action" class="shrink-0"><slot name="action" /></div>
    </div>
    <slot />
  </section>
</template>
