<script setup lang="ts">
// A Home section's component for the tests: a paragraph to find.
defineProps<{ navigateAway: () => void }>();
</script>

<template>
  <p data-testid="test.body" />
</template>
