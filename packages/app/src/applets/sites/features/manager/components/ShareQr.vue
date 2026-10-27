<script setup lang="ts">
import { encode } from 'uqr';
import { computed } from 'vue';

// A share's URL as a QR code (local sites Phase 3 plan §3.4): uqr's matrix, one <rect> per dark module, so nothing is
// parsed as markup. A quiet zone of four modules surrounds it, on a light background in every theme, as readers need.
const props = defineProps<{ text: string; label: string }>();

const QUIET = 4;
const qr = computed(() => encode(props.text, { ecc: 'M', border: 0 }));
const modules = computed(() =>
  qr.value.data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [{ x: x + QUIET, y: y + QUIET }] : []))),
);
const side = computed(() => qr.value.size + QUIET * 2);
</script>

<template>
  <svg
    :viewBox="`0 0 ${side} ${side}`"
    class="size-44 rounded-sm"
    role="img"
    :aria-label="label"
    shape-rendering="crispEdges"
    data-testid="sites.share.qr"
    :data-size="qr.size"
  >
    <rect :width="side" :height="side" fill="#ffffff" />
    <rect
      v-for="module in modules"
      :key="`${module.x},${module.y}`"
      :x="module.x"
      :y="module.y"
      width="1"
      height="1"
      fill="#000000"
      data-module
    />
  </svg>
</template>
