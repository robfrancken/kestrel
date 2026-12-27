<script setup lang="ts">
import type { ResolvedTheme } from '@suite/contracts';
import { CommonRadioGroupItem } from '@suite/ui-kit';
import { useId } from 'vue';

import ThemeSwatch from './ThemeSwatch.vue';

// A card of the appearance block's radio groups (design-language D5): a mini window, the radio that picks `value` and
// its name. It sits on surface-1 with the card radius of the shape it's drawn in; the picked one is ringed as every
// other picked card in Settings is (the kit's radio card; board SetAppearance), with no bar under it (UI consistency,
// 2026-12-27). The radio and the name share one line, and a long name ("High contrast light")
// wraps beside its radio, never under it. Theme cards put a badge after the name (slot `badge`), which wraps to its
// own line rather than cut the name, and actions below it.
defineProps<{ value: string; name: string; testid: string; theme?: ResolvedTheme }>();
const id = `swatch-card-${useId()}`;
</script>

<template>
  <div
    class="bg-card hover:bg-accent has-[[data-state=checked]]:ring-text relative flex w-44 flex-col gap-2 rounded-xl border p-2 has-[[data-state=checked]]:ring-[1.5px]"
  >
    <label :for="id" class="flex cursor-pointer flex-col gap-2">
      <ThemeSwatch v-bind="theme ? { theme } : {}" />
      <span class="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span data-slot="swatch-card-name" class="flex min-w-0 items-start gap-2">
          <CommonRadioGroupItem :id="id" :value="value" :data-testid="testid" class="mt-0.5" />
          <span class="min-w-0 break-words">{{ name }}</span>
        </span>
        <slot name="badge" />
      </span>
    </label>
    <slot />
  </div>
</template>
