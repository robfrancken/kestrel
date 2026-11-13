<script setup lang="ts">
// Written by hand (UI design pass, UI-33, board PatDialogs: Production): the field a dangerous action asks to be typed
// into first, usually a connection's or an environment's name. Its label (`label`, localized by the consumer: ui-kit
// has no locale files) sits above it; the input is ringed red until what was typed equals `expected` exactly, and an
// N/M counter shows how far along it is. It only reports: the consumer decides what typing it enables, so the rule
// stays in one place. The consumer's attributes (`data-testid`, `placeholder`, key handlers) go on the input.
import { computed, useAttrs, useId } from 'vue';

import { CommonInput } from '../input';
import { CommonLabel } from '../label';

defineOptions({ inheritAttrs: false });
const { expected, label } = defineProps<{ expected: string; label: string }>();
const model = defineModel<string>({ default: '' });
const attrs = useAttrs();
const ownId = useId();
const id = computed(() => (typeof attrs['id'] === 'string' ? attrs['id'] : `type-to-confirm-${ownId}`));
const matched = computed(() => model.value === expected);
</script>

<template>
  <div data-slot="type-to-confirm" class="grid gap-1.5" :data-matched="matched ? 'true' : 'false'">
    <CommonLabel :for="id" class="text-text-2 text-xs font-normal">{{ label }}</CommonLabel>
    <div class="relative">
      <CommonInput
        v-bind="attrs"
        :id="id"
        v-model="model"
        autocomplete="off"
        spellcheck="false"
        class="h-9 pr-14 font-mono"
        :class="matched ? '' : 'ring-danger ring-1 focus-visible:ring-2'"
      />
      <span
        data-slot="type-to-confirm-count"
        class="text-text-3 pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 font-mono text-xs tabular-nums"
        aria-hidden="true"
        >{{ `${model.length}/${expected.length}` }}</span
      >
    </div>
  </div>
</template>
