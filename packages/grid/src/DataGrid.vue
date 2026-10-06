<script setup lang="ts">
import type { RowSource } from './types';

// <DataGrid> (spec 02 §9.4). WP 1.9a builds it up: virtualization, cells, header.
defineProps<{ source: RowSource }>();
</script>

<template>
  <div data-testid="grid.root" role="grid"></div>
</template>
