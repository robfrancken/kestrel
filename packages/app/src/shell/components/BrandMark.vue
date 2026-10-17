<script setup lang="ts">
import { brandMark } from '@suite/brand';

// The brand's mark, monochrome (design-language design §7 item 11): currentColor with the far wing at reduced opacity,
// never the icon's colours. 18 px in the rail; Home's first run shows it larger.
withDefaults(defineProps<{ size?: number; testid?: string }>(), { size: 18, testid: 'shell.rail.mark' });
const mark = brandMark();
</script>

<template>
  <span class="flex" aria-hidden="true" :data-testid="testid">
    <svg :width="size" :height="size" viewBox="7 6 84 84" fill="currentColor">
      <path :d="mark.main" />
      <path :d="mark.shade" opacity="0.55" />
    </svg>
  </span>
</template>
