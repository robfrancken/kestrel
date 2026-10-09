<script setup lang="ts">
import { DataGrid } from '../src/index';
import { createSyntheticSource } from './synthetic-source';

// The demo harness (WP 1.9 item 12): `pnpm --filter @suite/grid dev`. The browser tests drive it through the
// query string: ?rows=, ?latency= (ms), ?cacheRows=, ?rowNumbers=1.
const query = new URLSearchParams(window.location.search);
const numberParam = (name: string): number | undefined => {
  const raw = query.get(name);
  return raw === null || raw === '' || Number.isNaN(Number(raw)) ? undefined : Number(raw);
};

const source = createSyntheticSource({
  rows: numberParam('rows'),
  latencyMs: numberParam('latency'),
  cacheRows: numberParam('cacheRows'),
});
const rowNumbers = query.get('rowNumbers') === '1';
</script>

<template>
  <div class="demo">
    <DataGrid :source="source" :row-numbers="rowNumbers" alternate-rows />
  </div>
</template>

<style scoped>
.demo {
  position: fixed;
  inset: 0;
}
</style>
