<script setup lang="ts">
import { brandMark } from '@suite/brand';

// The brand's mark, 18 px and monochrome (design-language design §7 item 11): currentColor with the far wing at
// reduced opacity, never the icon's colours.
const mark = brandMark();
</script>

<template>
  <span class="flex" aria-hidden="true" data-testid="shell.rail.mark">
    <svg class="size-[18px]" viewBox="7 6 84 84" fill="currentColor">
      <path :d="mark.main" />
      <path :d="mark.shade" opacity="0.55" />
    </svg>
  </span>
</template>
