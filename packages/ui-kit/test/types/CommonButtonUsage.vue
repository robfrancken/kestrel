<script setup lang="ts">
// Type test (WP 0.3 acceptance criterion 4), checked by `pnpm typecheck`: correct usage compiles, a wrong prop fails.
import { CommonButton } from '#ui-kit/index';
</script>

<template>
  <CommonButton variant="destructive" size="sm" data-testid="type-test.button">Delete</CommonButton>
  <!-- @vue-expect-error "nope" is not a CommonButton variant -->
  <CommonButton variant="nope">Broken</CommonButton>
</template>
