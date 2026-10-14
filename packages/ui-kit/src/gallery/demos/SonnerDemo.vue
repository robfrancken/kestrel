<script setup lang="ts">
import { toast } from 'vue-sonner';

import { CommonButton, CommonSonner } from '#ui-kit/common';
</script>

<template>
  <div>
    <CommonSonner />
    <CommonButton
      variant="outline"
      @click="toast.success('Export finished', { description: '1,000,000 rows in 3.4 s' })"
      >Show a toast</CommonButton
    >
  </div>
</template>
