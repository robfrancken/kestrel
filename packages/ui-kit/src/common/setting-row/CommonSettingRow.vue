<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): one setting, its label and an optional sentence of help on the left, its
// control on the right. Rows sit 14–16 px apart (the density's spacing) over a hairline, not in boxes. The default
// slot gets `{ id, labelId, describedBy }`: a labelable control takes `id` (the label's `for`), any other takes
// `labelId` as its aria-labelledby, and both take `describedBy` as their aria-describedby. `stacked` puts a wide
// control (a list, a key/value editor) under the label instead (UI-2), and the `message` slot shows a line under the
// row, across its width: an error, or a warning about the value. The `details` slot sits under the help, for what
// doesn't fit its one sentence (a "Details" fold of caveats and examples). It shows only while the row is hovered or
// holds the focus, or while it is open: faded, not hidden, so Tab still reaches it and tabbing into the row shows it.
import { computed, useId } from 'vue';

const props = defineProps<{
  label: string;
  help?: string;
  /** The control's id; one is made up without it. */
  id?: string;
  stacked?: boolean;
}>();

const ownId = useId();
const controlId = computed(() => props.id ?? `setting-${ownId}`);
const labelId = computed(() => `${controlId.value}-label`);
const helpId = computed(() => `${controlId.value}-help`);
</script>

<template>
  <div
    data-slot="setting-row"
    :data-stacked="stacked || undefined"
    class="group/setting border-line-faint flex flex-col gap-1 border-b py-2 last:border-b-0"
  >
    <div :class="stacked ? 'flex flex-col gap-2' : 'flex items-center justify-between gap-6'">
      <div class="min-w-0 flex-1">
        <label :id="labelId" :for="controlId" class="text-text text-sm font-medium">{{ label }}</label>
        <p v-if="help" :id="helpId" data-slot="setting-row-help" class="text-text-2 mt-0.5 text-xs">
          {{ help }}
        </p>
        <div
          v-if="$slots.details"
          data-slot="setting-row-details"
          class="mt-1 opacity-0 transition-opacity group-focus-within/setting:opacity-100 group-hover/setting:opacity-100 has-[[data-state=open]]:opacity-100 motion-reduce:transition-none"
        >
          <slot name="details" />
        </div>
      </div>
      <div data-slot="setting-row-control" :class="stacked ? 'min-w-0' : 'shrink-0'">
        <slot v-bind="{ id: controlId, labelId, describedBy: help ? helpId : undefined }" />
      </div>
    </div>
    <slot name="message" />
  </div>
</template>
