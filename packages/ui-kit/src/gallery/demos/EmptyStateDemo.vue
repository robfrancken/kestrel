<script setup lang="ts">
import { CommonButton } from '#ui-kit/common';
import { CommonEmptyState } from '#ui-kit/common/empty-state';
</script>

<template>
  <div class="grid max-w-[760px] gap-4 sm:grid-cols-2">
    <div class="min-h-60 rounded-xl shadow-[0_0_0_1px_var(--line-faint)]">
      <CommonEmptyState title="No databases yet">
        Add one to browse its tables and run queries.
        <template #actions><CommonButton>Add a database</CommonButton></template>
        <template #footnote>Found 4 in another app. <a href="#">Bring them in</a></template>
      </CommonEmptyState>
    </div>
    <div class="min-h-60 rounded-xl shadow-[0_0_0_1px_var(--line-faint)]">
      <CommonEmptyState title="Nothing matches “ordr”">
        Check the spelling, or clear the search.
        <template #actions><CommonButton variant="secondary">Clear the search</CommonButton></template>
      </CommonEmptyState>
    </div>
  </div>
</template>
