<script setup lang="ts">
// The grid a Home section lays its cards out in (approved canvas): three columns (each a third of what the two gaps
// leave), fewer once a column would be narrower than 240 px, one in a narrow window. A list, so a screen reader
// announces how many cards there are.
</script>

<template>
  <ul
    role="list"
    class="grid grid-cols-[repeat(auto-fill,minmax(max(240px,calc((100%-var(--spacing)*7)/3)),1fr))] gap-3.5"
  >
    <slot />
  </ul>
</template>
