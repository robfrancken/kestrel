<script setup lang="ts">
import { CommonBadge } from '@suite/ui-kit';

// The status badge for states the app produces (job, history, review and console outcomes; design-language design
// §3 item 4): the kit's status badge, so it has the one shape every status has (calm-UI pass, 2026-12-30): a dot and
// always a text label, in a soft pill only for warning and danger.
type Tone = 'success' | 'warning' | 'neutral' | 'danger';
defineProps<{ tone: Tone; label: string }>();
</script>

<template>
  <CommonBadge :tone="tone" class="shrink-0 whitespace-nowrap" data-testid="shared.statusPill">{{
    label
  }}</CommonBadge>
</template>
