<script setup lang="ts">
import { Database } from '@lucide/vue';

import { CommonBadge, CommonButton } from '#ui-kit/common';
import { CommonChip } from '#ui-kit/common/chip';
import { CommonIconTile } from '#ui-kit/common/icon-tile';
import { CommonListCard, CommonListRow } from '#ui-kit/common/list-card';
import { CommonProgressRing } from '#ui-kit/common/progress-ring';
</script>

<template>
  <CommonListCard title="Jump back in" :count="2" class="max-w-[560px]">
    <template #action><CommonButton variant="ghost">See all</CommonButton></template>
    <ul role="list" class="m-0 flex list-none flex-col p-0">
      <li>
        <CommonListRow title="orders" interactive>
          <template #lead>
            <CommonIconTile applet="database"><Database aria-hidden="true" /></CommonIconTile>
          </template>
          <template #meta>
            <CommonChip>staging-shop</CommonChip>
            <CommonChip>3 unsaved changes</CommonChip>
          </template>
        </CommonListRow>
      </li>
      <li>
        <CommonListRow title="#128 Add bulk refunds">
          <template #lead
            ><CommonIconTile applet="review"><Database aria-hidden="true" /></CommonIconTile
          ></template>
          <template #meta><CommonBadge tone="success">Passed</CommonBadge></template>
          <template #trailing>
            <CommonProgressRing :value="3" :max="7" applet="review" aria-label="3 of 7 steps" />
          </template>
        </CommonListRow>
      </li>
    </ul>
  </CommonListCard>
</template>
