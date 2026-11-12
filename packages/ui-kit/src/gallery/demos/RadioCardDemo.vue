<script setup lang="ts">
import { shallowRef } from 'vue';

import { CommonRadioCard, CommonRadioCardGroup } from '#ui-kit/common/radio-card';

const database = shallowRef('copy');
</script>

<template>
  <div class="flex max-w-[480px] flex-col gap-2">
    <p id="demo-radio-card-label" class="text-sm font-medium">Its database</p>
    <CommonRadioCardGroup v-model="database" aria-labelledby="demo-radio-card-label">
      <CommonRadioCard value="copy">
        <template #title>A copy of shop's database</template>
        Real-looking data. Best for testing.
      </CommonRadioCard>
      <CommonRadioCard value="seed">
        <template #title>A fresh database, seeded</template>
        Runs the migrations and the seeders.
      </CommonRadioCard>
      <CommonRadioCard value="shared" disabled>
        <template #title>Share shop's database</template>
        Not while shop runs on production.
      </CommonRadioCard>
    </CommonRadioCardGroup>
  </div>
</template>
