<script setup lang="ts">
import type { ConfirmQueue } from '../composables/confirm-queue';
import ConfirmDialog from './ConfirmDialog.vue';

// The root of the feature's own small app (see feature.ts): its dialogs.
defineProps<{ queue: ConfirmQueue }>();
</script>

<template>
  <ConfirmDialog :queue="queue" />
</template>
