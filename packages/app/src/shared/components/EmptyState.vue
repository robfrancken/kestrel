<script setup lang="ts">
import { CommonEmpty, CommonEmptyDescription, CommonEmptyHeader, CommonEmptyTitle } from '@suite/ui-kit';

// One sentence saying what belongs here, plus the main action in the default slot (spec 03 §8).
defineProps<{ title: string; description?: string }>();
</script>

<template>
  <CommonEmpty class="h-full" data-testid="shared.emptyState">
    <CommonEmptyHeader>
      <CommonEmptyTitle>{{ title }}</CommonEmptyTitle>
      <CommonEmptyDescription v-if="description">{{ description }}</CommonEmptyDescription>
    </CommonEmptyHeader>
    <slot />
  </CommonEmpty>
</template>
