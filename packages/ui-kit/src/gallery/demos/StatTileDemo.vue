<script setup lang="ts">
import { Database, GitPullRequest } from '@lucide/vue';

import { CommonBadge } from '#ui-kit/common';
import { CommonChip } from '#ui-kit/common/chip';
import { CommonSparkline } from '#ui-kit/common/sparkline';
import { CommonStatTile } from '#ui-kit/common/stat-tile';
</script>

<template>
  <div class="flex max-w-[720px] flex-wrap gap-3 [&>*]:min-w-[150px] [&>*]:flex-1">
    <CommonStatTile :value="3" label="Databases" applet="database" interactive>
      <template #icon><Database aria-hidden="true" /></template>
      <CommonBadge tone="success">All reachable</CommonBadge>
    </CommonStatTile>
    <CommonStatTile :value="2" label="Pull requests" applet="review">
      <template #icon><GitPullRequest aria-hidden="true" /></template>
      <CommonChip mono>shop.localhost</CommonChip>
    </CommonStatTile>
    <CommonStatTile :value="42" label="Requests a minute" applet="sites">
      <template #icon><Database aria-hidden="true" /></template>
      <CommonSparkline :values="[4, 6, 5, 9, 7, 11, 10]" applet="sites" />
    </CommonStatTile>
  </div>
</template>
