<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): one setting, its label and an optional sentence of help on the left, its
// control on the right. Rows sit 14–16 px apart (the density's spacing) over a hairline, not in boxes. The default
// slot gets `{ id, labelId, describedBy }`: a labelable control takes `id` (the label's `for`), any other takes
// `labelId` as its aria-labelledby, and both take `describedBy` as their aria-describedby.
import { computed, useId } from 'vue';

const props = defineProps<{
  label: string;
  help?: string;
  /** The control's id; one is made up without it. */
  id?: string;
}>();

const ownId = useId();
const controlId = computed(() => props.id ?? `setting-${ownId}`);
const labelId = computed(() => `${controlId.value}-label`);
const helpId = computed(() => `${controlId.value}-help`);
</script>

<template>
  <div
    data-slot="setting-row"
    class="border-line-faint flex items-center justify-between gap-6 border-b py-2 last:border-b-0"
  >
    <div class="min-w-0 flex-1">
      <label :id="labelId" :for="controlId" class="text-text text-sm font-medium">{{ label }}</label>
      <p v-if="help" :id="helpId" data-slot="setting-row-help" class="text-text-2 mt-0.5 text-xs">
        {{ help }}
      </p>
    </div>
    <div data-slot="setting-row-control" class="shrink-0">
      <slot v-bind="{ id: controlId, labelId, describedBy: help ? helpId : undefined }" />
    </div>
  </div>
</template>
