<script setup lang="ts">
import { useEnvironmentCue } from '../cue';

// The top hairline (design-language design §3 item 5): 2 px across the window in the cue colour, fading at both ends,
// for production and staging only. It replaces the 4 px accent strip and never takes a click.
const cue = useEnvironmentCue();
</script>

<template>
  <div
    v-if="cue?.loud"
    class="pointer-events-none absolute inset-x-0 top-0 z-50 h-[2px]"
    :style="{
      backgroundImage: `linear-gradient(90deg, transparent, ${cue.color} 22%, ${cue.color} 78%, transparent)`,
    }"
    aria-hidden="true"
    data-testid="shell.envCue.hairline"
  />
</template>
