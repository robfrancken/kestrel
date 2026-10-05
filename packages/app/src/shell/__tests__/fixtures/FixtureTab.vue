<script setup lang="ts">
import type { TabState } from '@suite/contracts';

defineProps<{ tab: TabState & { payload: { text: string } } }>();
</script>

<template>
  <p data-testid="fixture.tab.body">{{ tab.payload.text }}</p>
</template>
