<script setup lang="ts">
import { useEnvironmentCue } from '../cue';

// The top line (design-language design §3 item 5): a solid 3 px across the whole window in the cue colour, for
// production and staging only. It replaces the 4 px accent strip and never takes a click.
const cue = useEnvironmentCue();
</script>

<template>
  <div
    v-if="cue?.color"
    class="pointer-events-none absolute inset-x-0 top-0 z-50 h-[3px]"
    :style="{ backgroundColor: cue.color }"
    aria-hidden="true"
    data-testid="shell.envCue.hairline"
  />
</template>
