<script setup lang="ts">
import { CommonButton } from '#ui-kit/common';
import { CommonNotice } from '#ui-kit/common/notice';
</script>

<template>
  <div class="flex max-w-[680px] flex-col gap-3">
    <CommonNotice tone="needsYou">
      Production needs a database password before it can deploy.
      <template #action><CommonButton variant="outline">Add the password</CommonButton></template>
    </CommonNotice>
    <CommonNotice tone="failed">
      The deploy to Production failed.
      <template #action><CommonButton variant="outline">See what happened</CommonButton></template>
    </CommonNotice>
    <CommonNotice>Sync is paused on this computer.</CommonNotice>
  </div>
</template>
