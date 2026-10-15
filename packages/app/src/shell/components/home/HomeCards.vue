<script setup lang="ts">
// The grid a Home section lays its cards out in (home design §3): as many 240 px columns as fit, one in a narrow
// window. A list, so a screen reader announces how many cards there are.
</script>

<template>
  <ul role="list" class="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-2.5">
    <slot />
  </ul>
</template>
