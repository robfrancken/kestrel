<script setup lang="ts">
import type { EnvironmentTag } from '@suite/contracts';
import { computed } from 'vue';

// A connection's color, or its environment's (SAFE-4).
const props = defineProps<{ color: string | null; environment: EnvironmentTag }>();
const fill = computed(() => props.color ?? `var(--env-${props.environment})`);
</script>

<template>
  <span
    class="inline-block size-2.5 shrink-0 rounded-full"
    :style="{ background: fill }"
    aria-hidden="true"
    data-testid="shared.connectionColorDot"
  />
</template>
