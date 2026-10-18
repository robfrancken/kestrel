<script setup lang="ts">
// A Home section's component for the tests: leaves Home through the prop the shell gives it.
defineProps<{ navigateAway: () => void }>();
</script>

<template>
  <button type="button" data-testid="test.away" @click="navigateAway()" />
</template>
