<script setup lang="ts">
// Written by hand (UI design pass, UI-1b): one setting, its label and an optional sentence of help on the left, its
// control on the right. Rows sit 14–16 px apart (the density's spacing) over a hairline, not in boxes. The default
// slot gets `{ id, labelId, describedBy }`: a labelable control takes `id` (the label's `for`), any other takes
// `labelId` as its aria-labelledby, and both take `describedBy` as their aria-describedby. `stacked` puts a wide
// control (a list, a key/value editor) under the label instead (UI-2), and the `message` slot shows a line under the
// row, across its width: an error, or a warning about the value. The `details` slot holds what doesn't fit the one
// sentence (caveats and examples): a `detailsLabel` toggle at the end of the label's line opens it under the help. The
// toggle shows only while the row is hovered or holds the focus, or while it is open: faded, not hidden, so Tab still
// reaches it and tabbing into the row shows it. It sits on the label's line, which is short and never wraps, so a
// closed row reserves no line for it (at the end of the help, a hidden toggle would wrap a long sentence onto a blank
// line).
// Its test id is the row's own plus `.details.toggle`, and the open details' is the row's plus `.details`.
// Settings v2 (§1b): the `lead` slot puts a 30px grey icon tile (CommonIconTile) before the label; rows sit in a card,
// 12 px apart over a hairline.
import { ChevronRight } from '@lucide/vue';
import { computed, ref, useAttrs, useId } from 'vue';

import { childTestId } from '../child-test-id';
import { CommonCollapsible, CommonCollapsibleContent, CommonCollapsibleTrigger } from '../collapsible';

const props = defineProps<{
  label: string;
  help?: string;
  /** The details toggle's text ("Details"), shown when the `details` slot is filled. */
  detailsLabel?: string;
  /** The control's id; one is made up without it. */
  id?: string;
  stacked?: boolean;
}>();

const attrs = useAttrs();
const ownId = useId();
const controlId = computed(() => props.id ?? `setting-${ownId}`);
const labelId = computed(() => `${controlId.value}-label`);
const helpId = computed(() => `${controlId.value}-help`);
const detailsOpen = ref(false);
</script>

<template>
  <div
    data-slot="setting-row"
    :data-stacked="stacked || undefined"
    class="group/setting border-line-faint flex flex-col gap-1 border-b py-3 last:border-b-0"
  >
    <div :class="stacked ? 'flex flex-col gap-2' : 'flex items-center justify-between gap-6'">
      <div v-if="$slots.lead" data-slot="setting-row-lead" class="flex shrink-0 self-start">
        <slot name="lead" />
      </div>
      <CommonCollapsible v-model:open="detailsOpen" class="min-w-0 flex-1">
        <div class="flex items-baseline gap-2">
          <label :id="labelId" :for="controlId" class="text-text text-sm font-medium">{{ label }}</label>
          <CommonCollapsibleTrigger v-if="$slots.details" as-child>
            <button
              type="button"
              :data-testid="childTestId(attrs, 'details.toggle')"
              class="text-text-2 hover:text-text focus-visible:ring-ring/50 inline-flex items-center gap-0.5 rounded-sm text-xs whitespace-nowrap opacity-0 outline-none transition-opacity group-focus-within/setting:opacity-100 group-hover/setting:opacity-100 focus-visible:ring-3 data-[state=open]:opacity-100 motion-reduce:transition-none"
            >
              <ChevronRight
                aria-hidden="true"
                class="size-3 shrink-0 transition-transform motion-reduce:transition-none"
                :class="{ 'rotate-90': detailsOpen }"
              />
              <span>{{ detailsLabel }}</span>
            </button>
          </CommonCollapsibleTrigger>
        </div>
        <p v-if="help" :id="helpId" data-slot="setting-row-help" class="text-text-2 mt-0.5 text-xs">
          {{ help }}
        </p>
        <CommonCollapsibleContent
          v-if="$slots.details"
          data-slot="setting-row-details"
          :data-testid="childTestId(attrs, 'details')"
          class="pt-1"
        >
          <slot name="details" />
        </CommonCollapsibleContent>
      </CommonCollapsible>
      <div data-slot="setting-row-control" :class="stacked ? 'min-w-0' : 'shrink-0'">
        <slot v-bind="{ id: controlId, labelId, describedBy: help ? helpId : undefined }" />
      </div>
    </div>
    <slot name="message" />
  </div>
</template>
