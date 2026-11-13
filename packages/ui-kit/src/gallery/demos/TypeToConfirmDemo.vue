<script setup lang="ts">
import { shallowRef } from 'vue';

import { CommonTypeToConfirm } from '#ui-kit/common/type-to-confirm';

const typed = shallowRef('prod-e');
</script>

<template>
  <div class="grid w-80 gap-2">
    <CommonTypeToConfirm v-model="typed" expected="prod-eu" label="Type prod-eu to confirm" />
    <p class="text-text-3 text-xs">{{ typed === 'prod-eu' ? 'Matches' : 'Pale until it matches' }}</p>
  </div>
</template>
