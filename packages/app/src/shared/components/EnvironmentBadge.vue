<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonBadge } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { isLoud } from '#app/shell/cue';

// The environment pill (design-language design §3 item 5): always text, never colour alone (spec 03 §9). Production
// and staging are outlined in their tag's tokens with a ringed dot; the others are neutral with a plain dot, in the
// connection's own colour when it has one. The text is the tag's -text token, which the theme validator checks for
// contrast (WP 3.6, A11Y-6). Colours are inline var() styles: Tailwind doesn't scan dynamic class names.
const props = defineProps<{ environment: EnvironmentTag; label?: string; color?: string | null }>();
const { t } = useI18n();
const loud = computed(() => isLoud(props.environment));
const pill = computed(() => {
  const tag = props.environment;
  return loud.value
    ? {
        backgroundColor: `var(--env-${tag}-soft)`,
        borderColor: `var(--env-${tag}-border)`,
        color: `var(--env-${tag}-text)`,
      }
    : {};
});
const dot = computed(() => {
  const tag = props.environment;
  return loud.value
    ? { background: `var(--env-${tag})`, boxShadow: `0 0 0 3px var(--env-${tag}-border)` }
    : { background: props.color ?? `var(--env-${tag})` };
});
</script>

<template>
  <CommonBadge
    variant="outline"
    class="h-[22px] gap-1.5 px-2"
    :class="loud ? 'font-semibold' : 'border-line-strong text-text-2'"
    :style="pill"
    :data-testid="`shared.environmentBadge.${environment}`"
  >
    <span
      class="size-1.5 shrink-0 rounded-full"
      :style="dot"
      aria-hidden="true"
      data-testid="shared.environmentBadge.dot"
    />
    <!-- A label is the project's own name for the environment: data. -->
    <span class="truncate" :translate="label === undefined ? undefined : 'no'">{{
      label ?? t(`shell.environment.${environment}`)
    }}</span>
  </CommonBadge>
</template>
