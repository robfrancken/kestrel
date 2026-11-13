<script setup lang="ts">
import { shallowRef } from 'vue';

import { CommonSegmented } from '#ui-kit/common/segmented';

const theme = shallowRef('system');
const OPTIONS = [
  { value: 'system', label: 'Match computer' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];
</script>

<template>
  <CommonSegmented v-model="theme" :options="OPTIONS" aria-label="Light or dark" />
</template>
