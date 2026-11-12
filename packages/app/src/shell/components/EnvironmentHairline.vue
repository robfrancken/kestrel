<script setup lang="ts">
import { useEnvironmentCue } from '../cue';

// The top line (design-language design §3 item 5): a solid 2 px across the whole window in the cue colour, for
// production and staging only (quieter since the UI design pass, UI-1). It never takes a click.
const cue = useEnvironmentCue();
</script>

<template>
  <div
    v-if="cue?.color"
    class="pointer-events-none absolute inset-x-0 top-0 z-50 h-[2px]"
    :style="{ backgroundColor: cue.color }"
    aria-hidden="true"
    data-testid="shell.envCue.hairline"
  />
</template>
