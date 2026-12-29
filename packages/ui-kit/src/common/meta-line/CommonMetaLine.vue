<script setup lang="ts">
// Written by hand (calm-UI pass, 2026-12-29): a header's facts as one quiet line, "local.sqlite · 350 rows", in place
// of a row of chips. Each child is one fact, with its own test id; the dots between them are decoration. It takes its
// context's font size.
</script>

<template>
  <div
    data-slot="meta-line"
    class="text-text-2 flex min-w-0 flex-wrap items-center gap-x-1.5 [&>*+*]:before:me-1.5 [&>*+*]:before:content-['·'] [&>*+*]:before:text-text-3"
  >
    <slot />
  </div>
</template>
