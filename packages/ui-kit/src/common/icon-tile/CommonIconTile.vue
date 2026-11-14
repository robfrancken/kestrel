<script setup lang="ts">
// Written by hand (UI design pass §1b): the lead of a page header, a card or a row. A rounded square (radius 28% of its
// size) tinted with its colour, 8% in light and 14% in dark, holding the icon (the default slot): a status tone for a
// check or a failure (`tone`), its icon in that colour; else the neutral grey tile, its icon in the text colour. There
// is no colour per applet (principle 8, option C): an applet's tile is the grey one. It is decoration: the words
// beside it say what it shows, so the consumer marks its icon aria-hidden.
import { computed } from 'vue';

import { TONE_COLOR, type StatusTone } from '#ui-kit/common/status-line/tones';

export type IconTileSize = 30 | 32 | 36 | 40 | 44 | 52;

const { size = 36, tone = 'neutral' } = defineProps<{ size?: IconTileSize; tone?: StatusTone }>();

/** The icon inside, by tile size. */
const ICON: Record<IconTileSize, number> = { 30: 14, 32: 16, 36: 16, 40: 18, 44: 20, 52: 24 };

const style = computed(() => ({
  '--tile': TONE_COLOR[tone],
  '--tile-ink': tone === 'neutral' ? 'var(--foreground)' : TONE_COLOR[tone],
  '--tile-icon': `${ICON[size]}px`,
  width: `${size}px`,
  height: `${size}px`,
  borderRadius: `${Math.round(size * 0.28)}px`,
}));
</script>

<template>
  <span
    data-slot="icon-tile"
    :data-tone="tone"
    class="grid shrink-0 place-items-center bg-[color-mix(in_srgb,var(--tile)_8%,transparent)] text-(--tile-ink) dark:bg-[color-mix(in_srgb,var(--tile)_14%,transparent)] [&>svg]:size-(--tile-icon)"
    :style="style"
    ><slot
  /></span>
</template>
