<script setup lang="ts">
import { DataGrid } from '../src/index';
import { createSyntheticSource } from './synthetic-source';

// The demo harness (WP 1.9 item 12): `pnpm --filter @suite/grid dev`.
const source = createSyntheticSource();
</script>

<template>
  <DataGrid :source="source" />
</template>
