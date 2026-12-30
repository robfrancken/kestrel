<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { CommonBadge } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { isLoud } from '#app/shell/cue';

// The environment badge (UI design pass §1b, the v2 status badge): always text, never colour alone (spec 03 §9). A 6px
// dot in its tag's colour (Local grey, Staging amber, Production red) and the name in the tag's -text token, which the
// theme validator checks for contrast (WP 3.6, A11Y-6). Only the loud tags, staging and production, sit in a soft 22px
// pill in their tint: a quiet tag is the dot and its name alone, as the Project's environment picker shows it, so Local
// has one shape wherever it shows (calm-UI pass, 2026-12-30). A quiet tag's dot takes the connection's own colour when
// it has one; production and staging always keep theirs. Colours are inline var() styles: Tailwind doesn't scan dynamic
// class names.
const props = defineProps<{ environment: EnvironmentTag; label?: string; color?: string | null }>();
const { t } = useI18n();
const loud = computed(() => isLoud(props.environment));
const pill = computed(() => ({
  ...(loud.value ? { backgroundColor: `var(--env-${props.environment}-soft)` } : {}),
  color: `var(--env-${props.environment}-text)`,
}));
const dot = computed(() => ({
  background: (!loud.value && props.color) || `var(--env-${props.environment})`,
}));
</script>

<template>
  <CommonBadge
    variant="outline"
    class="h-[22px] gap-1.5 rounded-full border-transparent text-[calc(var(--suite-ui-font-size)*12/14)]"
    :class="loud ? 'px-2' : 'px-0'"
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
