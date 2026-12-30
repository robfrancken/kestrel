<script setup lang="ts">
// Written by hand (calm-UI pass, 2026-12-29): a header's facts as one quiet line, "local.sqlite · 350 rows", in place
// of a row of chips. Each child is one fact, with its own test id; the dots between them are decoration. It takes its
// context's font size. A child must be inline (a plain span): the dot is its ::before, so a flex child such as a badge
// or an avatar draws it inside itself, off the text's line. Wrap one in a plain span; a badge or an avatar inside sits
// on the text's middle, so the dot before it lines up with the words. The dot is always in the UI font, so a mono
// fact's dot keeps the line's spacing.
</script>

<template>
  <div
    data-slot="meta-line"
    class="text-text-2 flex min-w-0 flex-wrap items-center gap-x-1.5 [&>*+*]:before:me-1.5 [&>*+*]:before:content-['·'] [&>*+*]:before:text-text-3 [&>*+*]:before:font-sans [&_[data-slot=avatar]]:align-middle [&_[data-slot=badge]]:align-middle"
  >
    <slot />
  </div>
</template>
