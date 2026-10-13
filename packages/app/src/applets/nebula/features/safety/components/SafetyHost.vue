<script setup lang="ts">
import type { ConfirmQueue, ExecutionRequest, LowerLevelRequest } from '../composables/confirm-queue';
import ConfirmDialog from './ConfirmDialog.vue';
import LowerLevelDialog from './LowerLevelDialog.vue';

// The root of the feature's own small app (see feature.ts): its dialogs.
defineProps<{ queue: ConfirmQueue<ExecutionRequest>; lowerQueue: ConfirmQueue<LowerLevelRequest> }>();
</script>

<template>
  <ConfirmDialog :queue="queue" />
  <LowerLevelDialog :queue="lowerQueue" />
</template>
