<script setup lang="ts">
// The grid a Home section lays its cards out in (approved canvas): three columns, fewer once a column would be narrower
// than 240 px, one in a narrow window. A list, so a screen reader announces how many cards there are.
</script>

<template>
  <ul role="list" class="grid grid-cols-[repeat(auto-fill,minmax(max(240px,calc((100%-24px)/3)),1fr))] gap-3.5">
    <slot />
  </ul>
</template>
